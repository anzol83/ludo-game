import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { HomePage } from '../pages/HomePage.tsx';
import { NotFoundPage } from '../pages/NotFoundPage.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { RouteLoading } from './RouteLoading.tsx';
import { Analytics } from '@vercel/analytics/react';
import { redactAnalyticsEvent } from '../lib/analytics.ts';

// The landing page ships in the first bundle. Everything else (and the
// socket connection to the game server) loads only when someone plays.
const LocalGamePage = lazy(() => import('../pages/LocalGamePage.tsx').then((m) => ({ default: m.LocalGamePage })));
const NewRoomPage = lazy(() => import('../pages/NewRoomPage.tsx').then((m) => ({ default: m.NewRoomPage })));
const RoomPage = lazy(() => import('../pages/RoomPage.tsx').then((m) => ({ default: m.RoomPage })));

const page = (node: ReactNode) => (
  <ErrorBoundary>
    <Suspense fallback={<RouteLoading />}>{node}</Suspense>
  </ErrorBoundary>
);

const router = createBrowserRouter([
  { path: '/', element: page(<HomePage />) },
  { path: '/play', element: page(<LocalGamePage />) },
  { path: '/new', element: page(<NewRoomPage />) },
  { path: '/room/:code', element: page(<RoomPage />) },
  { path: '*', element: page(<NotFoundPage />) },
]);
export function App() {
  return (
    <>
      <RouterProvider router={router} />
      {/* Room codes are join keys: they never leave the browser in analytics. */}
      <Analytics beforeSend={redactAnalyticsEvent} />
    </>
  );
}
