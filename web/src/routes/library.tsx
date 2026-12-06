// The Library: every project's assets, or one of your folders' (?in=), as
// Mycelium's Files gallery draws a room's files (components/asset-gallery.tsx).
// A project's own Library is its page (routes/project.tsx).

import { useSearchParams } from "react-router";
import { AssetGallery, NoAssets } from "@/components/asset-gallery";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { useAssets } from "@/lib/asset-model";
import type { Where } from "@/lib/asset-files";
import { usePlaces } from "@/lib/places";
import { useProjectFolders } from "@/lib/project-folders";

export function LibraryPage() {
  const { places, assets } = usePlaces();
  const { loading, errors } = useAssets();
  const { layout } = useProjectFolders();
  const [params] = useSearchParams();
  const folder = layout.folders.find((f) => f.id === params.get("in"));
  const where: Where = folder ? { folder: folder.id } : "any";

  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>
          Library
          {folder && <span className="text-muted-foreground">/ {folder.name}</span>}
        </Crumb>
      </ShellSlot>
      <ShellSlot name="statusLeft">
        <span className="font-mono">.geumul/assets.jsonl</span>
      </ShellSlot>
      <AssetGallery
        assets={assets}
        places={places}
        where={where}
        loading={loading}
        empty={<NoAssets errors={errors} where={folder?.name} />}
      />
    </>
  );
}
