"use client";

/** Polite screen-reader announcement for useCopyToClipboard results. */
export default function CopyStatus({ copied, error, id }) {
  const matches = (value) => value != null && (id === undefined || value === id);
  return (
    <span aria-live="polite" className="sr-only">
      {matches(error) ? "Couldn't copy" : matches(copied) ? "Copied" : ""}
    </span>
  );
}
