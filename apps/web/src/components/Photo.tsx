// Pictures. The URLs are built by the shared Cloudinary helpers, the same ones the apps use, so a
// vendor's photo is cropped and padded identically in a browser and on a phone.
//
// next/image is deliberately not used: it would proxy every picture through the Next server, which
// is work Cloudinary already does, and in local development the API serves the originals itself.
import { cardImage, wideImage, type MediaRef } from '@eventseva/app-shared';
import { cloudName } from '@/lib/api';

interface Props {
  media: MediaRef | null;
  alt: string;
  /** Roughly how wide it lands on a desktop; the browser picks from the set below. */
  width: number;
  height?: number;
  className?: string;
  /** The picture the page is about, e.g. a vendor's cover: loaded eagerly rather than lazily. */
  priority?: boolean;
  sizes?: string;
}

/** The widths the browser chooses between, so a phone never downloads a desktop-sized photo. */
const widthsFor = (width: number) => [Math.round(width / 2), width, width * 2];

export function Photo({ media, alt, width, height, className = 'thumb', priority, sizes = '(max-width: 40rem) 100vw, 20rem' }: Props) {
  if (!media || !cloudName) {
    // No photo, or uploads are switched off on this server: a plain block, not a broken image.
    return <div className={className} role="img" aria-label={alt} />;
  }
  // Without a height the picture keeps its own shape — the stored dimensions, so the space is
  // reserved before it loads and the page does not jump. With one, it is padded into that box.
  const ratio = media.width && media.height ? media.height / media.width : 3 / 4;
  const h = height ?? Math.round(width * ratio);
  const cloud = cloudName;
  const url = (w: number) => (height === undefined ? wideImage(cloud, media.publicId, w) : cardImage(cloud, media.publicId, w, Math.round((w * h) / width)));
  return (
    <img
      className={className}
      src={url(width)}
      srcSet={widthsFor(width)
        .map((w) => `${url(w)} ${w}w`)
        .join(', ')}
      sizes={sizes}
      alt={alt}
      width={width}
      height={h}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={priority ? 'high' : undefined}
    />
  );
}
