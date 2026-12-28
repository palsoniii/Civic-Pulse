import {
  CreateComplaintSchema,
  ListComplaintsQuerySchema,
  LoginSchema,
  PageQuerySchema,
  UpdateComplaintStatusSchema,
} from '../../packages/shared-types/src/index';
import type { Complaint, ComplaintStatus, NotificationPreferences, PhotoUpload } from '../../apps/web/src/types';
import { admin, departments, HOUR, samples, slaHours, users } from './data';

// The rules of the five services, for one visitor and without a server. test/backend.test.ts compares them with the
// real ones where it can. Nothing here knows about the browser, so the tests can run it.

interface StoredComplaint extends Complaint {
  reporterId: string;
}
interface Photo {
  id: string;
  complaintId: string;
  url: string;
}
interface Upload extends PhotoUpload {
  complaintId: string;
  ownerId: string;
  sent?: string;
  readyAt?: number;
}
export interface State {
  complaints: StoredComplaint[];
  history: { id: string; complaintId: string; fromStatus: ComplaintStatus; toStatus: ComplaintStatus; changedBy: string; reason?: string; changedAt: string }[];
  photos: Photo[];
  uploads: Upload[];
  departments: { id: string; name: string; zone: string; contactEmail: string }[];
  /** Oldest first. The last one of a complaint counts */
  assignments: { id: string; complaintId: string; departmentId: string; assignedBy: string; assignedAt: string }[];
  notifications: { id: string; userId: string; channel: 'IN_APP'; eventType: string; payload: string; status: 'SENT'; read: boolean; sentAt: string }[];
  preferences: Record<string, NotificationPreferences>;
  /** Who a page reload signs back in. The real app has a cookie for that */
  session: string | null;
}

export interface ApiRequest {
  method: string;
  /** Below /api/v1 */
  path: string;
  params?: Record<string, unknown>;
  body?: unknown;
  token?: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}

export const TRANSITIONS: Record<ComplaintStatus, ComplaintStatus[]> = {
  OPEN: ['IN_PROGRESS', 'REJECTED'],
  IN_PROGRESS: ['RESOLVED', 'OPEN'],
  RESOLVED: ['CLOSED', 'IN_PROGRESS'],
  CLOSED: [],
  REJECTED: [],
};
const ACTIVE: ComplaintStatus[] = ['OPEN', 'IN_PROGRESS'];
const MAX_PHOTOS = 5;
/** The real system hands a photo to a worker, so it does not appear at once */
const PHOTO_MS = 1500;

const PATH_TO: Record<ComplaintStatus, ComplaintStatus[]> = {
  OPEN: ['OPEN'],
  IN_PROGRESS: ['OPEN', 'IN_PROGRESS'],
  RESOLVED: ['OPEN', 'IN_PROGRESS', 'RESOLVED'],
  CLOSED: ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'],
  REJECTED: ['OPEN', 'REJECTED'],
};

export function createState(now = Date.now()): State {
  const state: State = {
    complaints: [], history: [], photos: [], uploads: [], departments: structuredClone(departments), assignments: [],
    notifications: [], preferences: {}, session: null,
  };
  for (const [short, reporterId, category, priority, status, hours, department, lat, lng, address, description, photos] of samples) {
    const id = `${short}-0000-4000-8000-000000000000`;
    const filed = now - hours * HOUR;
    const at = (step: number) => new Date(filed + (step * hours * HOUR) / 5).toISOString();
    const steps = PATH_TO[status];
    state.complaints.push({
      id, reporterId, category, priority, status, lat, lng, address, description, createdAt: at(0), updatedAt: at(steps.length - 1),
    });
    if (department !== null) {
      state.assignments.push({
        id: crypto.randomUUID(), complaintId: id, departmentId: departments[department].id, assignedBy: admin.id,
        assignedAt: new Date(filed + HOUR).toISOString(),
      });
    }
    notify(state, 'complaint.created', reporterId, { complaint_id: id }, at(0));
    steps.slice(1).forEach((toStatus, i) => {
      const fromStatus = steps[i];
      state.history.push({ id: crypto.randomUUID(), complaintId: id, fromStatus, toStatus, changedBy: admin.id, changedAt: at(i + 1) });
      notify(state, 'complaint.status_changed', reporterId, { complaint_id: id, from_status: fromStatus, to_status: toStatus }, at(i + 1));
    });
    for (const name of photos) state.photos.push({ id: crypto.randomUUID(), complaintId: id, url: `/samples/${name}.svg` });
  }
  state.complaints.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const entry of state.notifications) entry.read = now - Date.parse(entry.sentAt) > 26 * HOUR;
  return state;
}

function notify(state: State, eventType: string, userId: string, payload: Record<string, string>, sentAt = new Date().toISOString()) {
  state.notifications.push({
    id: crypto.randomUUID(), userId, channel: 'IN_APP', eventType, payload: JSON.stringify(payload), status: 'SENT', read: false, sentAt,
  });
}

function find(state: State, id: string): StoredComplaint {
  const complaint = state.complaints.find((c) => c.id === id);
  if (!complaint) throw new ApiError(404, 'Complaint not found', 'COMPLAINT_NOT_FOUND');
  return complaint;
}

const page = <T>(rows: T[], { page: number, limit }: { page: number; limit: number }) => ({
  data: rows.slice((number - 1) * limit, number * limit), total: rows.length, page: number, limit,
});

const currentAssignment = (state: State, complaintId: string) => state.assignments.findLast((a) => a.complaintId === complaintId);

/** Answers one request and changes the state, or throws an ApiError or a ZodError. */
export function handle(state: State, { method, path, params = {}, body, token }: ApiRequest, now = Date.now()): { status: number; data: unknown } {
  const [resource, a, b] = path.split('/').filter(Boolean);
  const route = `${method.toUpperCase()} /${[resource, a, b].filter(Boolean).join('/')}`;
  const ok = (data: unknown, status = 200) => ({ status, data });
  const session = (user: (typeof users)[number]) => {
    const { password: _password, ...visible } = user;
    return ok({ accessToken: `demo-${user.id}`, user: { ...visible, createdAt: new Date(now).toISOString() } });
  };

  // ── user-service ──
  if (route === 'POST /users/login') {
    const { email, password } = LoginSchema.parse(body);
    const user = users.find((u) => u.email === email && u.password === password);
    if (!user) throw new ApiError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
    state.session = user.id;
    return session(user);
  }
  if (route === 'POST /users/refresh') {
    const user = users.find((u) => u.id === state.session);
    if (!user) throw new ApiError(401, 'No session', 'INVALID_REFRESH_TOKEN');
    return session(user);
  }
  if (route === 'POST /users/logout') {
    state.session = null;
    return ok({});
  }
  if (route === 'POST /users/register') throw new ApiError(403, 'Registration is closed in the demo', 'REGISTRATION_CLOSED');

  const viewer = users.find((u) => `demo-${u.id}` === token);
  if (!viewer) throw new ApiError(401, 'Please sign in', 'UNAUTHORIZED');
  const isAdmin = viewer.role === 'ADMIN';
  const adminOnly = () => {
    if (!isAdmin) throw new ApiError(403, 'Forbidden', 'FORBIDDEN');
  };
  const canSee = (reporterId: string) => isAdmin || reporterId === viewer.id;
  const visible = <T extends { reporterId: string }>(complaint: T): Omit<T, 'reporterId'> => {
    if (canSee(complaint.reporterId)) return complaint;
    const { reporterId: _reporterId, ...rest } = complaint;
    return rest;
  };
  const historyOf = (complaint: StoredComplaint) =>
    state.history
      .filter((h) => h.complaintId === complaint.id)
      .map(({ changedBy, ...entry }) => (canSee(complaint.reporterId) ? { ...entry, changedBy } : entry));
  const detail = (complaint: StoredComplaint) => {
    finishPhotos(state, now);
    return visible({
      ...complaint,
      history: historyOf(complaint),
      mediaRefs: state.photos
        .filter((p) => p.complaintId === complaint.id)
        .map(({ id, url }) => ({ id, mediaUrl: url, thumbnailUrl: url, mediaType: 'image' })),
    });
  };

  // ── complaint-service ──
  if (resource === 'complaints') {
    if (route === 'GET /complaints') {
      const query = ListComplaintsQuerySchema.parse(params);
      const rows = state.complaints.filter((c) =>
        (!query.status || c.status === query.status) && (!query.category || c.category === query.category));
      return ok(page(rows.map(visible), query));
    }
    if (route === 'GET /complaints/my') {
      return ok(page(state.complaints.filter((c) => c.reporterId === viewer.id), PageQuerySchema.parse(params)));
    }
    if (route === 'POST /complaints') {
      const { location, ...input } = CreateComplaintSchema.parse(body);
      const at = new Date(now).toISOString();
      const complaint: StoredComplaint = {
        id: crypto.randomUUID(), reporterId: viewer.id, category: input.category, description: input.description,
        lat: location?.lat ?? input.lat!, lng: location?.lng ?? input.lng!, address: input.address ?? null,
        priority: input.priority ?? 'MEDIUM', status: 'OPEN', createdAt: at, updatedAt: at,
      };
      state.complaints.unshift(complaint);
      notify(state, 'complaint.created', viewer.id, { complaint_id: complaint.id }, at);
      return ok(complaint, 201);
    }
    if (method.toUpperCase() === 'GET' && a && !b) return ok(detail(find(state, a)));
    if (method.toUpperCase() === 'GET' && b === 'history') return ok(historyOf(find(state, a)));
    if (method.toUpperCase() === 'PATCH' && b === 'status') {
      adminOnly();
      const { status, reason } = UpdateComplaintStatusSchema.parse(body);
      const complaint = find(state, a);
      const from = complaint.status;
      if (!TRANSITIONS[from].includes(status)) throw new ApiError(400, `Invalid transition: ${from} → ${status}`, 'INVALID_TRANSITION');
      const at = new Date(now).toISOString();
      Object.assign(complaint, { status, updatedAt: at });
      state.history.push({ id: crypto.randomUUID(), complaintId: a, fromStatus: from, toStatus: status, changedBy: viewer.id, reason, changedAt: at });
      notify(state, 'complaint.status_changed', complaint.reporterId, { complaint_id: a, from_status: from, to_status: status }, at);
      return ok(detail(complaint));
    }
  }

  // ── media-service ──
  if (route === 'GET /media/uploads') {
    finishPhotos(state, now);
    return ok(state.uploads
      .filter((u) => u.complaintId === params.complaintId && u.ownerId === viewer.id && u.readyAt)
      .map(({ id, status, error }) => ({ id, status, error })));
  }
  if (route === 'POST /media/uploads') {
    const { complaintId } = body as { complaintId: string };
    if (find(state, complaintId).reporterId !== viewer.id) {
      throw new ApiError(403, 'Only the person who filed the complaint can add photos', 'NOT_OWNER');
    }
    if (state.uploads.filter((u) => u.complaintId === complaintId && u.status !== 'FAILED').length >= MAX_PHOTOS) {
      throw new ApiError(409, `A complaint can have ${MAX_PHOTOS} photos`, 'TOO_MANY_PHOTOS');
    }
    const id = crypto.randomUUID();
    state.uploads.push({ id, complaintId, ownerId: viewer.id, status: 'PROCESSING' });
    return ok({ id, url: STORAGE_URL, fields: { key: id } }, 201);
  }
  if (resource === 'media' && a === 'uploads' && path.endsWith('/confirm')) {
    const upload = state.uploads.find((u) => u.id === b && u.ownerId === viewer.id);
    if (!upload) throw new ApiError(404, 'Upload not found', 'UPLOAD_NOT_FOUND');
    if (upload.sent) upload.readyAt ??= now + PHOTO_MS;
    else Object.assign(upload, { status: 'FAILED', error: 'The photo was not uploaded', readyAt: now });
    return ok({ id: upload.id, status: upload.status, error: upload.error });
  }

  // ── admin-service ──
  if (resource === 'admin') {
    adminOnly();
    const count = (status: ComplaintStatus) => state.complaints.filter((c) => c.status === status).length;
    if (route === 'GET /admin/dashboard/summary') {
      return ok({ open: count('OPEN'), in_progress: count('IN_PROGRESS'), resolved: count('RESOLVED'), departments: state.departments.length });
    }
    const current = state.complaints.flatMap((c) => currentAssignment(state, c.id) ?? []);
    if (route === 'GET /admin/departments') {
      return ok(state.departments.map((d) => ({ ...d, _count: { assignments: current.filter((x) => x.departmentId === d.id).length } })));
    }
    if (route === 'GET /admin/assignments') {
      return ok(current.map((x) => ({ ...x, department: { name: state.departments.find((d) => d.id === x.departmentId)!.name } })));
    }
    if (route === 'GET /admin/sla/violations') return ok(violations(state, now));
    if (a === 'complaints' && path.endsWith('/assign')) {
      const complaint = find(state, b);
      const { departmentId } = body as { departmentId: string };
      if (!ACTIVE.includes(complaint.status)) {
        throw new ApiError(409, `A complaint that is ${complaint.status} cannot be assigned`, 'NOT_ASSIGNABLE');
      }
      if (!state.departments.some((d) => d.id === departmentId)) throw new ApiError(404, 'Department not found', 'DEPARTMENT_NOT_FOUND');
      if (currentAssignment(state, b)?.departmentId === departmentId) {
        throw new ApiError(409, 'Complaint is already assigned to this department', 'ALREADY_ASSIGNED');
      }
      const assignment = { id: crypto.randomUUID(), complaintId: b, departmentId, assignedBy: viewer.id, assignedAt: new Date(now).toISOString() };
      state.assignments.push(assignment);
      notify(state, 'complaint.assigned', complaint.reporterId, { complaint_id: b, department_id: departmentId }, assignment.assignedAt);
      return ok(assignment, 201);
    }
  }

  // ── notification-service ──
  if (resource === 'notifications') {
    if (route === 'GET /notifications/me') {
      return ok(state.notifications.filter((n) => n.userId === viewer.id).sort((x, y) => y.sentAt.localeCompare(x.sentAt)).slice(0, 50));
    }
    if (b === 'read') {
      const entry = state.notifications.find((n) => n.id === a && n.userId === viewer.id);
      if (!entry) throw new ApiError(404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
      entry.read = true;
      return ok(entry);
    }
    if (a === 'preferences') {
      const preferences = state.preferences[viewer.id] ?? { userId: viewer.id, emailEnabled: true, smsEnabled: false, pushEnabled: true };
      if (method.toUpperCase() === 'PATCH') Object.assign(preferences, body);
      state.preferences[viewer.id] = preferences;
      return ok(preferences);
    }
  }
  return notFound();
}

function notFound(): never {
  throw new ApiError(404, 'Not found', 'NOT_FOUND');
}

/** Where the app sends the file itself. In the real system that is the storage, not a service */
export const STORAGE_URL = '/demo-storage';

export function savePhoto(state: State, id: string, url: string): void {
  const upload = state.uploads.find((u) => u.id === id);
  if (upload) upload.sent = url;
}

function finishPhotos(state: State, now: number): void {
  for (const upload of state.uploads) {
    if (upload.status !== 'PROCESSING' || !upload.readyAt || upload.readyAt > now) continue;
    state.photos.push({ id: upload.id, complaintId: upload.complaintId, url: upload.sent! });
    upload.status = 'READY';
    delete upload.sent;
  }
}

/** The clock runs from the first assignment, as in apps/admin-service/src/services/sla.service.ts */
function violations(state: State, now: number) {
  return state.complaints.filter((c) => ACTIVE.includes(c.status)).flatMap((c) => {
    const first = state.assignments.find((x) => x.complaintId === c.id);
    if (!first) return [];
    const resolutionHours = slaHours[c.priority];
    const hoursOverdue = (now - Date.parse(first.assignedAt)) / HOUR - resolutionHours;
    if (hoursOverdue <= 0) return [];
    return [{
      complaintId: c.id, departmentId: currentAssignment(state, c.id)!.departmentId, assignedAt: first.assignedAt,
      resolutionHours, hoursOverdue: Number(hoursOverdue.toFixed(2)),
    }];
  });
}
