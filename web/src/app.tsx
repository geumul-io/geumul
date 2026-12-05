import type { ReactNode } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CustomTheme } from "@/lib/custom-themes";
import { LiveProvider } from "@/lib/live";
import { ProjectsProvider } from "@/lib/projects";

/** Everything above the router: theme, the live socket, projects, tooltips. */
export function Providers({
  children,
  connect,
  loadCustomTheme,
}: {
  children: ReactNode;
  /** For tests: makes the live socket. */
  connect?: (url: string) => WebSocket;
  /** For tests: where Mycelium's theme comes from. */
  loadCustomTheme?: () => Promise<CustomTheme | null>;
}) {
  return (
    <ThemeProvider loadCustom={loadCustomTheme}>
      <LiveProvider connect={connect}>
        <ProjectsProvider>
          <TooltipProvider>{children}</TooltipProvider>
        </ProjectsProvider>
      </LiveProvider>
    </ThemeProvider>
  );
}
