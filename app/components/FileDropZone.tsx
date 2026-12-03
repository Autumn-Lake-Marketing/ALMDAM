"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { UploadCloud } from "lucide-react";
import { SelectionPreview } from "@/app/components/SelectionPreview";
import { mergePicks } from "@/lib/large-upload";

function syncInputFiles(input: HTMLInputElement, files: File[]) {
  if (files.length === 0) {
    input.value = "";
    return;
  }
  const dt = new DataTransfer();
  for (const file of files) dt.items.add(file);
  input.files = dt.files;
}

export function FileDropZone({
  inputClass,
  multiple = true,
  accept,
  files,
  onChange,
  preview = false,
  disabled = false,
  required = true,
}: {
  inputClass: string;
  multiple?: boolean;
  accept?: string;
  files?: File[];
  onChange?: (files: File[]) => void;
  preview?: boolean;
  disabled?: boolean;
  required?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [names, setNames] = useState<string[]>([]);

  useLayoutEffect(() => {
    if (!inputRef.current || files === undefined) return;
    syncInputFiles(inputRef.current, files);
  }, [files]);

  /**
   * Picking or dropping again adds to the list (same name, size, and date listed once).
   * The input then mirrors the whole list, so after a remove the same file can be picked again.
   */
  function applyFiles(list: File[]) {
    if (!onChange) {
      setNames((multiple ? list : list.slice(0, 1)).map((f) => f.name));
      return;
    }
    const next = mergePicks(files ?? [], list, multiple);
    onChange(next);
    if (inputRef.current) syncInputFiles(inputRef.current, next);
  }

  function onDragOver(e: React.DragEvent) {
    e.preventDefault();
    if (disabled) return;
    setDragging(true);
  }

  function onDragLeave(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    const dropped = Array.from(e.dataTransfer.files);
    if (onChange) {
      applyFiles(dropped);
      return;
    }
    if (!inputRef.current) return;
    const next = multiple ? dropped : dropped.slice(0, 1);
    const dt = new DataTransfer();
    next.forEach((f) => dt.items.add(f));
    inputRef.current.files = dt.files;
    setNames(next.map((f) => f.name));
  }

  function onInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    applyFiles(Array.from(e.target.files ?? []));
  }

  return (
    <div
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`mt-1 rounded-lg border-2 border-dashed p-4 transition-colors ${
        dragging ? "border-ink bg-subtle" : "border-border-strong bg-surface"
      }`}
    >
      <p className="mb-2 flex items-center gap-2 text-xs text-ink-muted">
        <UploadCloud className="h-4 w-4 shrink-0" aria-hidden />
        {dragging ? "Release to add" : multiple ? "Drag files here, or choose below. New picks are added to the list." : "Drag a file here, or choose below"}
      </p>
      <input
        ref={inputRef}
        type="file"
        name="file"
        multiple={multiple}
        accept={accept}
        required={required}
        disabled={disabled}
        onChange={onInputChange}
        className={inputClass}
      />
      {preview && files && onChange ? (
        <SelectionPreview
          files={files}
          disabled={disabled}
          onRemove={(file) => onChange(files.filter((f) => f !== file))}
        />
      ) : names.length > 1 ? (
        <p className="mt-1 text-xs text-ink-muted">
          {names.length} files selected: {names.join(", ")}
        </p>
      ) : null}
    </div>
  );
}
