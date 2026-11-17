import { Suspense, type ReactNode } from "react"
import { DashboardShell } from "@/components/dashboard/shell/dashboard-shell"

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <DashboardShell>{children}</DashboardShell>
    </Suspense>
  )
}
