"use client";

import { useSearchParams } from "next/navigation";

export function SettingsAlerts() {
  const params = useSearchParams();
  const error = params.get("error");
  const saved = params.get("saved");
  if (!error && !saved) return null;
  return (
    <div className="mb-4 space-y-2">
      {error ? (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="alert alert-success">
          Saved.
        </p>
      ) : null}
    </div>
  );
}
