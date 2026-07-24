"use client";

import { CopilotKit } from "@copilotkit/react-core/v2";

export function Providers({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <CopilotKit
      runtimeUrl="/api/copilotkit"
      showDevConsole={false}
      enableInspector={false}
      onError={(error) => {
        console.error("ForkLab runtime error", error);
      }}
    >
      {children}
    </CopilotKit>
  );
}
