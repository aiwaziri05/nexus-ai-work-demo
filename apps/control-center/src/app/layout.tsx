import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/providers';
import { ControlCenterShell } from '@/components/shell';
import './globals.css';

export const metadata: Metadata = {
  title: 'Nexus Control Center — Internal AI Integration Operations',
  description:
    'Private internal FDE and operations console for managing tenants, external software integrations, AI voice agents, calls, and usage metering.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased">
        <Providers>
          <ControlCenterShell>{children}</ControlCenterShell>
        </Providers>
      </body>
    </html>
  );
}
