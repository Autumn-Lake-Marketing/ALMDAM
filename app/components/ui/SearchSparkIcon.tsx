/**
 * The Library search icon (batch 10-29b, item 1): a magnifier whose ring opens at the top right,
 * where a four-point sparkle sits, with a handle at the bottom right. Rounded strokes in
 * currentColor. Without `sparkle` (smart search off) the ring is closed and there is no star.
 */
export function SearchSparkIcon({ sparkle = true, className }: { sparkle?: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
      focusable="false"
    >
      {sparkle ? (
        <>
          {/* The ring, from its top round the left and bottom to its right side; open at the top right. */}
          <path d="M10.6 3.9A7.2 7.2 0 1 0 17.8 11.1" />
          <path d="M15.8 1.9C16.5 4.5 17.7 5.7 20.3 6.4C17.7 7.1 16.5 8.3 15.8 10.9C15.1 8.3 13.9 7.1 11.3 6.4C13.9 5.7 15.1 4.5 15.8 1.9Z" fill="currentColor" strokeWidth={1.2} />
        </>
      ) : (
        <circle cx="10.6" cy="11.1" r="7.2" />
      )}
      <path d="M15.8 16.3L20.4 20.9" />
    </svg>
  );
}
