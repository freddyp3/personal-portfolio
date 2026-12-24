"use client";

import { useEffect, useRef } from "react";

interface Props {
  src: string;
  poster: string;
  width: number;
  height: number;
  className?: string;
  volume?: number;
}

export default function DemoVideo({
  src,
  poster,
  width,
  height,
  className,
  volume = 0.5,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
  }, [volume]);

  return (
    <video
      ref={videoRef}
      controls
      // the poster stands in until play is pressed, so nothing is downloaded
      // for visitors who only read the page
      preload="none"
      poster={poster}
      width={width}
      height={height}
      className={className}
      src={src}
    >
      Your browser does not support the video tag.
    </video>
  );
}
