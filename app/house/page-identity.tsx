"use client";

import { useEffect } from "react";
import { IconHints } from "./icon-hints";

export function PageIdentity({ product }: { product: string }) {
  useEffect(() => {
    const update = () => {
      const heading = document.querySelector("main h1, h1")?.textContent?.trim();
      document.title = heading && !heading.includes(product) ? heading + " · " + product : product;
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [product]);
  return <IconHints />;
}
