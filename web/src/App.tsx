import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { RouterProvider, type DataRouter } from 'react-router';
import { useRefetchWhenServerBack } from '@/api/query-client';
import { HintToaster, Toaster } from '@/components/ui/sonner';
import { HINT_TOASTER_ID } from '@/components/shell/IconHint';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AuthGate } from '@/routing/AuthGate';

export interface AppProps {
  queryClient: QueryClient;
  router: DataRouter;
}

export function App({ queryClient, router }: AppProps) {
  useRefetchWhenServerBack(queryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <AuthGate>
          <RouterProvider router={router} />
        </AuthGate>
        <Toaster position="top-center" />
        <HintToaster id={HINT_TOASTER_ID} />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
