import Image from "next/image";

/**
 * Corporate Core marks. Two-color artwork sits on light pages.
 * The light horizontal mark is the white lettering for a dark bar.
 */
export function BrandMark({
  variant = "horizontal",
  onDark = false,
  className,
}: {
  variant?: "horizontal" | "stacked";
  onDark?: boolean;
  className?: string;
}) {
  if (variant === "stacked") {
    return (
      <Image
        src="/brand/logo-stacked.png"
        alt="Autumn Lake Healthcare"
        width={319}
        height={238}
        priority
        className={className ?? "h-16 w-auto"}
      />
    );
  }
  return (
    <Image
      src={onDark ? "/brand/logo-horizontal-light.png" : "/brand/logo-horizontal.png"}
      alt="Autumn Lake Healthcare"
      width={1088}
      height={261}
      priority
      className={className ?? "h-8 w-auto"}
    />
  );
}
