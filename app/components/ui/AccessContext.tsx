"use client";

import { createContext, useContext } from "react";
import type { AppRole } from "@/lib/auth-rules";
import { roleAccess, type Access } from "@/lib/access-grant-rules";

/**
 * What the signed-in person can do right now (role plus access grants), from the staff layout.
 * Buttons and menus read it to show only what the server will allow; the server checks every
 * request again. The layout re-renders it when the router refreshes (AccessWatcher), so a change
 * to the person's role or grants reaches the page without a reload.
 */
const AccessContext = createContext<Access | null>(null);

export function AccessProvider({ access, children }: { access: Access; children: React.ReactNode }) {
  return <AccessContext.Provider value={access}>{children}</AccessContext.Provider>;
}

/** The person's access inside the staff layout, or null outside it. */
export function useStaffAccess(): Access | null {
  return useContext(AccessContext);
}

/** The person's access, or the defaults for `role` outside the staff layout. */
export function useAccess(role: AppRole): Access {
  const access = useContext(AccessContext);
  return access && access.role === role ? access : roleAccess(role);
}
