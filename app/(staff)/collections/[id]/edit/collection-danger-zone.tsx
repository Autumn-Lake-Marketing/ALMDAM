import { NoticeForm, SubmitButton } from "@/app/components/ui/SubmitButton";
import { deleteCollectionAction, setCollectionArchivedAction } from "./actions";

/**
 * Archive or delete a collection (admins). Archiving hides it and turns off its live share and
 * gallery links; deleting removes it for good. The files stay in the library either way.
 */
export function CollectionDangerZone({
  collectionId,
  name,
  archivedAt,
}: {
  collectionId: string;
  name: string;
  archivedAt: string | null;
}) {
  return (
    <section className="card max-w-2xl space-y-5 p-5" aria-labelledby="collection-archive-heading">
      <div className="space-y-1">
        <h2 id="collection-archive-heading" className="text-base font-semibold text-ink">
          Archive or delete
        </h2>
        <p className="text-sm text-ink-muted">The files in this collection stay in the library either way.</p>
      </div>

      <NoticeForm action={setCollectionArchivedAction} className="space-y-2">
        <input type="hidden" name="id" value={collectionId} />
        <input type="hidden" name="archived" value={archivedAt ? "false" : "true"} />
        <p className="text-sm text-ink">
          {archivedAt
            ? "This collection is archived. Unarchive it to show it on Collections again. Links that were turned off stay off."
            : "Archiving hides this collection from Collections and Add to collection, and turns off its live share and gallery links."}
        </p>
        <SubmitButton
          idle={archivedAt ? "Unarchive collection" : "Archive collection"}
          pending={archivedAt ? "Unarchiving…" : "Archiving…"}
          className="btn btn-secondary"
        />
      </NoticeForm>

      <NoticeForm action={deleteCollectionAction} className="space-y-2 border-t border-border pt-4">
        <input type="hidden" name="id" value={collectionId} />
        <p className="text-sm text-ink">
          Deleting removes the collection for good. Its share and gallery links stop working. This cannot be undone.
        </p>
        <label className="block text-sm">
          <span className="field-label">Type “{name}” to confirm</span>
          <input name="confirm_name" className="field mt-1 w-full" autoComplete="off" required />
        </label>
        <SubmitButton idle="Delete collection" pending="Deleting…" className="btn btn-danger" />
      </NoticeForm>
    </section>
  );
}
