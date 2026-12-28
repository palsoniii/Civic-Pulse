import type { ComplaintCategory, ComplaintStatus, Priority } from '../../apps/web/src/types';

export const HOUR = 3_600_000;

export const users = [
  { id: '00000000-0000-4000-8000-000000000001', email: 'citizen@demo.example', password: 'demo-citizen', role: 'CITIZEN' },
  { id: '00000000-0000-4000-8000-000000000002', email: 'admin@demo.example', password: 'demo-admin', role: 'ADMIN' },
] as const;
export const [citizen, admin] = users;
/** Someone else in town. Nobody can sign in as them. */
export const neighbour = '00000000-0000-4000-8000-000000000003';

export const departments = ['Roads & Infrastructure', 'Water Supply', 'Street Lighting', 'Waste Management'].map((name, i) => ({
  id: `00000000-0000-4000-8000-0000000001${i}0`,
  name,
  zone: 'City-Wide',
  contactEmail: 'department@demo.example',
}));

/** Hours to solve a complaint, as in infra/kubernetes/chart/files/demo-reset.sh */
export const slaHours: Record<Priority, number> = { LOW: 120, MEDIUM: 72, HIGH: 24, CRITICAL: 4 };

type Sample = [
  id: string, reporter: string, category: ComplaintCategory, priority: Priority, status: ComplaintStatus,
  /** Since it was filed. An assignment comes one hour later */
  hours: number, department: number | null, lat: number, lng: number, address: string, text: string, photos: string[],
];

const me = citizen.id;
const other = neighbour;

export const samples: Sample[] = [
  ['5e0c91d2', me, 'STREETLIGHT', 'HIGH', 'OPEN', 2, null, 19.0596, 72.8295, 'Hill Road, Bandra West, Mumbai', 'Two streetlights are out next to the school gate. Children walk here before sunrise.', ['streetlight']],
  ['b17a4f08', me, 'POTHOLE', 'HIGH', 'IN_PROGRESS', 31, 0, 19.0728, 72.8826, 'LBS Marg, Kurla West, Mumbai', 'Deep pothole in the left lane. Motorbikes swerve into traffic to avoid it.', ['pothole']],
  ['c93e6a51', other, 'WATER_LEAK', 'CRITICAL', 'IN_PROGRESS', 9, 1, 19.1197, 72.8468, 'SV Road, Andheri West, Mumbai', 'A burst water main floods the street, and the shops have no water.', ['leak']],
  ['2d8f07bc', other, 'GARBAGE', 'MEDIUM', 'OPEN', 5, null, 19.0178, 72.8478, 'Gokhale Road, Dadar West, Mumbai', 'Bins have not been emptied for days and rubbish spills onto the pavement.', ['garbage']],
  ['f4461b9e', me, 'WATER_LEAK', 'MEDIUM', 'RESOLVED', 96, 1, 19.0551, 72.8402, 'Turner Road, Bandra West, Mumbai', 'Water leaks from a pipe joint and makes the pavement slippery.', ['leak']],
  ['806cd735', other, 'STREETLIGHT', 'MEDIUM', 'IN_PROGRESS', 82, 2, 19.0863, 72.9081, 'MG Road, Ghatkopar East, Mumbai', 'Three streetlights in a row are out. The street is dark after seven.', ['streetlight']],
  ['19ab3fe4', me, 'GARBAGE', 'LOW', 'CLOSED', 260, 3, 19.0269, 72.8553, 'Five Gardens, Matunga, Mumbai', 'Garden waste was left next to the playground after the clean-up.', []],
  ['e7520c6d', other, 'POTHOLE', 'MEDIUM', 'OPEN', 14, 0, 19.1075, 72.8263, 'Juhu Tara Road, Juhu, Mumbai', 'Row of small potholes that fill with water when it rains.', ['pothole']],
  ['3c94d8a0', other, 'OTHER', 'HIGH', 'IN_PROGRESS', 20, 0, 18.9402, 72.8356, 'DN Road, Fort, Mumbai', 'The crossing in front of the station has lost its markings. Cars no longer stop.', ['crossing']],
  ['a60be127', me, 'OTHER', 'LOW', 'REJECTED', 150, null, 19.0635, 72.8351, 'Carter Road, Bandra West, Mumbai', 'Please add more benches along the promenade, there are not enough.', []],
  ['6f13c5d9', other, 'WATER_LEAK', 'HIGH', 'RESOLVED', 60, 1, 19.1334, 72.9133, 'Central Avenue, Powai, Mumbai', 'A hydrant drips all day and has washed out the edge of the road.', []],
  ['d2e87043', other, 'GARBAGE', 'HIGH', 'OPEN', 28, 3, 19.0434, 72.8615, 'Sion Main Road, Sion, Mumbai', 'Building rubble was dumped on the pavement. Wheelchairs cannot pass.', ['garbage']],
  ['48b5fa16', other, 'STREETLIGHT', 'LOW', 'CLOSED', 300, 2, 19.2094, 72.8526, 'Mahavir Nagar, Kandivali West, Mumbai', 'A streetlight stays on all day and wastes electricity.', []],
  ['9a71e2cf', me, 'POTHOLE', 'CRITICAL', 'RESOLVED', 48, 0, 19.0760, 72.8777, 'CST Road, Kurla West, Mumbai', 'The road has sunk around a manhole cover right after the bus stop.', ['pothole']],
  ['04dc96b8', other, 'OTHER', 'MEDIUM', 'OPEN', 1, null, 18.9667, 72.8186, 'Tardeo Road, Tardeo, Mumbai', 'The signal for pedestrians stays red, so people cross between cars.', ['crossing']],
];
