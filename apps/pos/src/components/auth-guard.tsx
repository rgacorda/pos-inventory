"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { apiClient } from "@/lib/api-client";
import { readStoredUser } from "@/lib/session-cashiers";
import { UserRole } from "@pos/shared-types";

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [allowed, setAllowed] = useState(pathname === "/login");

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;

    const allow = (value: boolean) => {
      if (!cancelled) setAllowed(value);
    };

    const token = apiClient.getAccessToken();

    if (token && pathname === "/login") {
      router.push("/");
      return () => {
        cancelled = true;
      };
    }

    if (!token && pathname !== "/login") {
      allow(false);
      router.push("/login");
      return () => {
        cancelled = true;
      };
    }

    const user = readStoredUser();
    if (user?.role === UserRole.SUPER_ADMIN || (user && !user.organizationId)) {
      apiClient.logout();
      allow(false);
      router.push("/login");
      return () => {
        cancelled = true;
      };
    }

    allow(pathname === "/login" || !!token);
    return () => {
      cancelled = true;
    };
  }, [pathname, router]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!apiClient.getAccessToken() || pathname === "/login") return;

    const check = () => {
      if (document.visibilityState === "hidden") return;
      apiClient.checkSession().catch(() => undefined);
    };
    check();
    const intervalId = window.setInterval(check, 60000);
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pathname]);

  if (!allowed && pathname !== "/login") return null;
  return <>{children}</>;
}
