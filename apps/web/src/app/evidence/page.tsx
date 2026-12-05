import type { Metadata } from "next";
import { ProofView } from "@/components/evidence/proof-view";

export const metadata: Metadata = { title: "Proof" };

export default function EvidencePage() {
  return (
    <div className="container-site pt-14 pb-8 sm:pt-20">
      <ProofView />
    </div>
  );
}
