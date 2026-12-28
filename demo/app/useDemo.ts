import { admin, citizen } from './data';

const accounts = [
  { name: 'Continue as citizen', email: citizen.email, password: citizen.password },
  { name: 'Continue as admin', email: admin.email, password: admin.password },
];

/** In place of apps/web/src/hooks/useDemo.ts: the login page shows these two as buttons */
export const useDemo = () => ({ accounts, resetAt: '' });
