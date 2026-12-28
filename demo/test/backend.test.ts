import { beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { assertValidTransition } from '../../apps/complaint-service/src/services/status.service';
import { ApiError, createState, handle, savePhoto, TRANSITIONS, type State } from '../app/backend';
import { admin, citizen, HOUR, samples } from '../app/data';
import type { ComplaintStatus } from '../../apps/web/src/types';

const NOW = Date.parse('2026-01-15T12:00:00Z');
const asCitizen = `demo-${citizen.id}`;
const asAdmin = `demo-${admin.id}`;
let state: State;
beforeEach(() => {
  state = createState(NOW);
});

const call = <T = Record<string, unknown>>(token: string | undefined, method: string, url: string, body?: unknown, params?: Record<string, unknown>, now = NOW) =>
  handle(state, { method, path: url, body, params, token }, now).data as T;
function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof ApiError ? `${error.status} ${error.code}` : (error as Error).name;
  }
  return 'ok';
}
const valid = { category: 'POTHOLE', description: 'A pothole that is deep enough.', lat: 19, lng: 72.8 };
const file = () => call<{ id: string }>(asCitizen, 'POST', '/complaints', valid).id;

describe('sample data', () => {
  it('has what a visitor should find', () => {
    expect(state.complaints).toHaveLength(15);
    expect(new Set(state.complaints.map((c) => c.status)).size).toBe(5);
    expect(state.departments).toHaveLength(4);
    expect(call<unknown[]>(asAdmin, 'GET', '/admin/sla/violations')).toHaveLength(4);
    for (const photo of samples.flatMap((s) => s.at(-1) as string[])) {
      expect(existsSync(path.join(import.meta.dirname, `../public/samples/${photo}.svg`))).toBe(true);
    }
  });
  it('only contains status changes that are allowed', () => {
    for (const { fromStatus, toStatus } of state.history) expect(TRANSITIONS[fromStatus]).toContain(toStatus);
  });
});

describe('the same rules as the services', () => {
  it('allows exactly the status changes of complaint-service', () => {
    const all = Object.keys(TRANSITIONS) as ComplaintStatus[];
    for (const from of all) {
      for (const to of all) {
        let real = true;
        try {
          assertValidTransition(from, to);
        } catch {
          real = false;
        }
        expect(TRANSITIONS[from].includes(to), `${from} to ${to}`).toBe(real);
      }
    }
  });
  it('checks who is asking', () => {
    const id = file();
    expect(code(() => call(undefined, 'GET', '/complaints'))).toBe('401 UNAUTHORIZED');
    expect(code(() => call(undefined, 'POST', '/users/login', { email: citizen.email, password: 'wrong' }))).toBe('401 INVALID_CREDENTIALS');
    expect(code(() => call(asCitizen, 'PATCH', `/complaints/${id}/status`, { status: 'IN_PROGRESS' }))).toBe('403 FORBIDDEN');
    for (const url of ['/admin/dashboard/summary', '/admin/departments', '/admin/sla/violations', '/admin/assignments']) {
      expect(code(() => call(asCitizen, 'GET', url)), url).toBe('403 FORBIDDEN');
    }
  });
  it('hides who filed a complaint from other citizens', () => {
    const other = state.complaints.find((c) => c.reporterId !== citizen.id)!;
    expect(call(asCitizen, 'GET', `/complaints/${other.id}`)).not.toHaveProperty('reporterId');
    expect(call(asAdmin, 'GET', `/complaints/${other.id}`)).toHaveProperty('reporterId');
    const { data } = call<{ data: object[] }>(asCitizen, 'GET', '/complaints');
    expect(data.filter((c) => 'reporterId' in c)).toHaveLength(state.complaints.filter((c) => c.reporterId === citizen.id).length);
  });
  it('validates a new complaint with the schema of the API', () => {
    expect(code(() => call(asCitizen, 'POST', '/complaints', { ...valid, description: 'short' }))).toBe('ZodError');
    expect(code(() => call(asCitizen, 'POST', '/complaints', { ...valid, lat: 91 }))).toBe('ZodError');
  });
  it('assigns a department once, and only while there is work to do', () => {
    const id = file();
    const [first, second] = state.departments;
    const assign = (departmentId: string, complaint = id) => code(() => call(asAdmin, 'POST', `/admin/complaints/${complaint}/assign`, { departmentId }));
    expect([assign(first.id), assign(first.id), assign(second.id), assign('nobody')]).toEqual(['ok', '409 ALREADY_ASSIGNED', 'ok', '404 DEPARTMENT_NOT_FOUND']);
    expect(assign(first.id, state.complaints.find((c) => c.status === 'CLOSED')!.id)).toBe('409 NOT_ASSIGNABLE');
  });
  it('counts the deadline from the first assignment', () => {
    const id = file();
    const [first, second] = state.departments;
    call(asAdmin, 'POST', `/admin/complaints/${id}/assign`, { departmentId: first.id });
    call(asAdmin, 'POST', `/admin/complaints/${id}/assign`, { departmentId: second.id }, undefined, NOW + 70 * HOUR);
    const late = call<{ complaintId: string }[]>(asAdmin, 'GET', '/admin/sla/violations', undefined, undefined, NOW + 73 * HOUR).find((v) => v.complaintId === id);
    expect(late).toMatchObject({ departmentId: second.id, resolutionHours: 72, hoursOverdue: 1 });
  });
  it('tells the citizen when something changes', () => {
    const id = file();
    call(asAdmin, 'PATCH', `/complaints/${id}/status`, { status: 'IN_PROGRESS' }, undefined, NOW + 1000);
    const [latest] = call<{ eventType: string; payload: string; read: boolean }[]>(asCitizen, 'GET', '/notifications/me');
    expect(latest).toMatchObject({ eventType: 'complaint.status_changed', read: false });
    expect(JSON.parse(latest.payload)).toEqual({ complaint_id: id, from_status: 'OPEN', to_status: 'IN_PROGRESS' });
  });
  it('takes five photos and not more, from the person who filed the complaint', () => {
    const id = file();
    const begin = (token = asCitizen) => call<{ id: string }>(token, 'POST', '/media/uploads', { complaintId: id });
    expect(code(() => begin(asAdmin))).toBe('403 NOT_OWNER');
    const uploads = Array.from({ length: 5 }, () => begin().id);
    expect(code(() => begin())).toBe('409 TOO_MANY_PHOTOS');
    savePhoto(state, uploads[0], 'data:image/jpeg;base64,AA==');
    call(asCitizen, 'POST', `/media/uploads/${uploads[0]}/confirm`);
    const photos = (now: number) => call<{ mediaRefs: object[] }>(asCitizen, 'GET', `/complaints/${id}`, undefined, undefined, now).mediaRefs;
    expect(photos(NOW)).toHaveLength(0);
    expect(photos(NOW + 2000)).toHaveLength(1);
  });
});
