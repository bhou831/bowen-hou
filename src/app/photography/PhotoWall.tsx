'use client';

import { useMemo } from 'react';
import Image from 'next/image';
import type { Collection } from '@/lib/photo-utils';

/*
 * Masonry wall of collection covers in their real proportions.
 *
 * The DOM stays in chronological order (newest first) so keyboard and screen
 * reader order matches the content order. Columns are built without JS
 * measurement: each cover is assigned to the shortest column ahead of time
 * from its stored width/height, then a column-direction flex container with
 * `order` and gutter-sized break items lays the columns out. The container
 * height is a CSS expression of the column width (container query units), so
 * the layout is final on first paint and never shifts as images load.
 *
 * Column counts per breakpoint must match `.photo-wall` in globals.css (below 640px the wall is one plain column, so no placement is used).
 */
const COLUMN_COUNTS = [2, 3, 4] as const;
type ColumnCount = (typeof COLUMN_COUNTS)[number];

// Caption + row gap as a fraction of column width; only used to balance
// columns, so an approximation is fine.
const CAPTION_WEIGHT = 0.3;

interface Placement {
  /** Column index for each collection, in DOM order. */
  columns: number[];
  /** CSS length for the tallest column. */
  height: string;
}

function placeIntoColumns(collections: Collection[], count: number): Placement {
  const weights = new Array(count).fill(0);
  const ratios: number[][] = Array.from({ length: count }, () => []);
  const columns = collections.map((collection) => {
    const heightRatio = collection.coverHeight / collection.coverWidth;
    let shortest = 0;
    for (let column = 1; column < count; column++) {
      if (weights[column] < weights[shortest] - 1e-9) shortest = column;
    }
    weights[shortest] += heightRatio + CAPTION_WEIGHT;
    ratios[shortest].push(heightRatio);
    return shortest;
  });

  const columnHeights = ratios
    .filter((column) => column.length > 0)
    .map((column) => {
      const imageRatio = column.reduce((sum, ratio) => sum + ratio, 0);
      return `calc(var(--wall-col) * ${imageRatio.toFixed(5)} + ${column.length} * var(--wall-caption) + ${column.length - 1} * var(--wall-gap-y))`;
    });

  // A couple of pixels of slack absorbs sub-pixel rounding so an item never
  // wraps into the next column.
  const height = columnHeights.length
    ? `calc(max(${columnHeights.join(', ')}) + 2px)`
    : '0px';

  return { columns, height };
}

export default function PhotoWall({
  collections,
  onSelect,
}: {
  collections: Collection[];
  onSelect: (collection: Collection, trigger: HTMLButtonElement) => void;
}) {
  const placements = useMemo(
    () =>
      Object.fromEntries(
        COLUMN_COUNTS.map((count) => [
          count,
          placeIntoColumns(collections, count),
        ]),
      ) as Record<ColumnCount, Placement>,
    [collections],
  );

  const wallStyle = Object.fromEntries(
    COLUMN_COUNTS.map((count) => [
      `--wall-height-${count}`,
      placements[count].height,
    ]),
  ) as React.CSSProperties;

  // Items in column c get order 2c; the break before column c+1 gets 2c+1.
  const breaks = Array.from(
    { length: Math.max(...COLUMN_COUNTS) - 1 },
    (_, index) => (
      <li
        key={`break-${index}`}
        aria-hidden="true"
        role="presentation"
        className="photo-wall-break"
        style={
          Object.fromEntries(
            COLUMN_COUNTS.map((count) => [
              `--order-${count}`,
              // Unused breaks are hidden in CSS; the value is irrelevant.
              index < count - 1 ? 2 * index + 1 : 0,
            ]),
          ) as React.CSSProperties
        }
        data-break={index + 1}
      />
    ),
  );

  return (
    // Extra side margins so the wall sits inside the page like a hung print
    // wall; the inner frame is the width the column maths measures.
    <div className="px-2 sm:px-4 md:px-10 xl:px-20">
      <div className="photo-wall-frame">
        {/* role="list" keeps list semantics in Safari despite list-style: none. */}
        <ul role="list" className="photo-wall" style={wallStyle}>
          {collections.map((collection, index) => (
            <li
              key={collection.id}
              className="photo-wall-item"
              style={
                Object.fromEntries(
                  COLUMN_COUNTS.map((count) => [
                    `--order-${count}`,
                    2 * placements[count].columns[index],
                  ]),
                ) as React.CSSProperties
              }
            >
              <button
                type="button"
                className="photo-wall-card group block w-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 focus-visible:ring-offset-4 focus-visible:ring-offset-white"
                title={collection.title}
                onClick={(event) => onSelect(collection, event.currentTarget)}
              >
                <span
                  className="relative block overflow-hidden bg-gray-100"
                  style={{
                    aspectRatio: `${collection.coverWidth} / ${collection.coverHeight}`,
                  }}
                >
                  <Image
                    src={collection.coverImage}
                    alt=""
                    fill
                    className="photo-wall-image object-cover"
                    quality={90}
                    priority={index < 4}
                  />
                </span>
                <span className="photo-wall-caption font-light text-gray-900">
                  <span className="photo-wall-title">{collection.title}</span>
                </span>
              </button>
            </li>
          ))}
          {breaks}
        </ul>
      </div>
    </div>
  );
}
