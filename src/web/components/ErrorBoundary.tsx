import { Component, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { m } from "../i18n.ts";

/** Shows a message instead of a blank page when rendering throws. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | undefined }> {
  override state: { error: Error | undefined } = { error: undefined };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="grid h-full place-items-center p-6">
        <div className="flex max-w-xl flex-col items-start gap-3">
          <p className="text-danger">{m["errors.crashed"]()}</p>
          <pre className="w-full overflow-auto rounded-md bg-default p-3 text-xs whitespace-pre-wrap">{error.message}</pre>
          <Button size="sm" onPress={() => location.reload()}>
            {m["errors.reload"]()}
          </Button>
        </div>
      </div>
    );
  }
}
