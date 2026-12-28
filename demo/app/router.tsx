import { createBrowserRouter as create, Navigate, type RouteObject } from 'react-router-dom';
import { DemoBanner } from './DemoBanner';

export * from 'react-router-dom';

/** In place of react-router-dom's own: the app lives below /blue or /green here, and nobody can register */
export const createBrowserRouter = (routes: RouteObject[]) =>
  create(
    routes.map((route): RouteObject => {
      if (route.path === '/register') return { path: '/register', element: <Navigate to="/login" replace /> };
      if (route.path === '*') return { path: '*', element: <><DemoBanner />{route.element}</> };
      return route;
    }),
    { basename: import.meta.env.BASE_URL }
  );
