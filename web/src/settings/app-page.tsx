// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
//
// From mycelium-frontend/src/components/settings/app-connection.tsx's
// StartAtLogin. Changed for geumul: the app's page holds only that.

import { desktopMachine, useStartAtLogin } from "@/lib/desktop";
import { Row, Section, SettingsPage, Toggle } from "@/settings/settings-ui";

/** The desktop app's own settings, in the app only: Start at Login. */
export function AppPage() {
  const { on, set } = useStartAtLogin();
  return (
    <SettingsPage title="Geumul app" scope={`Kept by the app on this ${desktopMachine()}.`}>
      <Section title="Start">
        <Row id="app.autostart" label="Start Geumul when I log in" help="Changes right away.">
          <Toggle label="Start Geumul when I log in" checked={!!on} disabled={on === undefined} onChange={set} />
        </Row>
      </Section>
    </SettingsPage>
  );
}
