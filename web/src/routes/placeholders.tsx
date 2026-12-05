// Library and History arrive in v1; the shell keeps their places.

import { History, Library, type LucideIcon } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";

function Placeholder({ name, icon, description }: { name: string; icon: LucideIcon; description: string }) {
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>{name}</Crumb>
      </ShellSlot>
      <EmptyState icon={icon} title={`${name} comes in v1`} description={description} className="h-full" />
    </>
  );
}

export function LibraryPage() {
  return (
    <Placeholder
      name="Library"
      icon={Library}
      description="Every model you have, with its size, triangles and checks, ready to use in a scene."
    />
  );
}

export function HistoryPage() {
  return (
    <Placeholder
      name="History"
      icon={History}
      description="Every build and render of a scene over time, to compare and roll back."
    />
  );
}
