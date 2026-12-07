import { Compass } from "lucide-react";
import { Link, useLocation } from "react-router";
import { APP_GLOSS, Mark } from "@/components/brand";
import { EmptyState } from "@/components/empty-state";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { buttonVariants } from "@/components/ui/button";

export function NotFoundPage() {
  const { pathname } = useLocation();
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>Not found</Crumb>
      </ShellSlot>
      <div className="flex h-full flex-col items-center justify-center gap-6 p-6">
        <figure className="flex flex-col items-center gap-2">
          <Mark height={64} label="Geumul (그물)" />
          <figcaption className="text-label text-muted-foreground">{APP_GLOSS}</figcaption>
        </figure>
        <EmptyState
          icon={Compass}
          title={`Nothing at ${pathname}`}
          action={
            <Link to="/" className={buttonVariants({ variant: "default", size: "sm" })}>
              Home
            </Link>
          }
          // Its own padding would push it away from the mark; the gap above spaces them.
          className="py-0"
        />
      </div>
    </>
  );
}
