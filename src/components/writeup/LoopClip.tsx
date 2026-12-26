"use client";

import { useEffect, useRef } from "react";

interface Props {
  src: string;
  poster: string;
  label: string;
  width: number;
  height: number;
  className?: string;
}

// a short silent clip that loops like a GIF, at a fraction of the size; it
// stays on its poster for visitors who prefer reduced motion
export default function LoopClip({ label, ...props }: Props) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    video.muted = true;
    // only download and play it while it is on screen
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) video.play().catch(() => {});
      else video.pause();
    });
    observer.observe(video);
    return () => observer.disconnect();
  }, []);

  return (
    <video
      ref={ref}
      aria-label={label}
      muted
      loop
      playsInline
      preload="none"
      {...props}
    />
  );
}
