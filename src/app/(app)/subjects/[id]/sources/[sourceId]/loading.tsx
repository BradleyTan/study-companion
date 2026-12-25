export default function SourceLoading() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading file">
      <div className="skeleton h-8 w-48" />
      {/* A scanned source: the action panel and page cards (scan-reading.md 7). */}
      <div className="skeleton h-40" />
      <div className="skeleton h-40" />
      <div className="skeleton h-40" />
    </div>
  );
}
