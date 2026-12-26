export default function Loading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading the episode">
      <div className="skeleton h-6 w-40" />
      <div className="skeleton h-9 w-72" />
      <div className="flex justify-center gap-6"><div className="skeleton h-16 w-16" /><div className="skeleton h-16 w-16" /></div>
      <div className="skeleton h-14 w-64" />
      <div className="flex max-w-[65ch] flex-col gap-3">
        {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="skeleton h-12" />)}
      </div>
    </div>
  );
}
