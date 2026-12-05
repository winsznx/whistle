import type { Metadata } from "next";
import { HealthView } from "@/components/health/health-view";

export const metadata: Metadata = { title: "System health" };

export default function HealthPage() {
  return (
    <div className="container-site flex flex-col gap-10 pt-14 pb-8 sm:pt-20">
      <h1 className="text-[2.5rem] leading-[1.05] font-semibold tracking-tight sm:text-[3.5rem]">System health</h1>
      <HealthView />
    </div>
  );
}
