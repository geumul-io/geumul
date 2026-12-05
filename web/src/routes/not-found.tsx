import { Compass } from "lucide-react";
import { Link, useLocation } from "react-router";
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
      <EmptyState
        icon={Compass}
        title={`Nothing at ${pathname}`}
        action={
          <Link to="/" className={buttonVariants({ variant: "default", size: "sm" })}>
            Home
          </Link>
        }
        className="h-full"
      />
    </>
  );
}
