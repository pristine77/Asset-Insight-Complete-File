"use client";

import { useEffect, useState, type ImgHTMLAttributes } from "react";

// Keep the original File intact for upload. Give each thumbnail a stable URL
// so adding a photo does not reload every other high-resolution image.
export default function SalvageThumbnail({ file, ...props }: { file: File } & Omit<ImgHTMLAttributes<HTMLImageElement>, "src">) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img {...props} src={src} loading="lazy" decoding="async" />;
}
