import '@fontsource-variable/archivo/wdth.css';
import './design/index.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { routes } from './app/router.tsx';
import { startPwa } from './lib/pwa.ts';

/**
 * By default this library holds a change made offline and sends it when the connection returns.
 * Here that could be a payment nobody is expecting any more, so without a connection every request fails at once.
 */
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1, networkMode: 'always' }, mutations: { networkMode: 'always', retry: false } } });

startPwa();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}><RouterProvider router={createBrowserRouter(routes)} /></QueryClientProvider>
  </StrictMode>,
);
