export const BROKEN_PATH: string;
export function choose(green: number, ticket: number): 'blue' | 'green';
export function answer(version: 'blue' | 'green', broken: boolean, path: string): 200 | 500;
export function share(value: unknown): number;
