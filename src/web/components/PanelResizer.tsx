import { useRef, type RefObject } from "react";

export const KEY_WIDTH_DEFAULT = 256;
export const SIDEBAR_WIDTH_DEFAULT = 256;
const MIN = 160;
const STEP = 16;

/**
 * Draggable vertical divider on the right edge of a panel. The width is kept between a minimum
 * and a share of the container, so the panel on the other side is never squeezed out.
 */
export function PanelResizer(props: {
  width: number;
  onChange: (width: number) => void;
  container: RefObject<HTMLElement | null>;
  /** Width restored by double click and Home. */
  defaultWidth: number;
  /** Largest share of the container the panel may take. */
  maxShare: number;
  /** Class that makes the divider visible, e.g. "@3xl:block". */
  show: string;
  label: string;
  /** Tells while dragging, so a width transition can be turned off meanwhile. */
  onDragging?: (dragging: boolean) => void;
}) {
  const { width, onChange, container, defaultWidth, maxShare, onDragging } = props;
  const start = useRef<{ x: number; w: number }>(undefined);
  const set = (w: number) => {
    const max = Math.max(MIN, (container.current?.clientWidth ?? 1200) * maxShare);
    onChange(Math.round(Math.min(Math.max(w, MIN), max)));
  };
  const end = () => {
    start.current = undefined;
    onDragging?.(false);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuenow={width}
      aria-valuemin={MIN}
      tabIndex={0}
      className={`relative z-20 hidden w-0 shrink-0 cursor-col-resize touch-none select-none ${props.show}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: width };
        onDragging?.(true);
      }}
      onPointerMove={(e) => start.current && set(start.current.w + e.clientX - start.current.x)}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => set(defaultWidth)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") set(width - STEP);
        else if (e.key === "ArrowRight") set(width + STEP);
        else if (e.key === "Home") set(defaultWidth);
        else return;
        e.preventDefault();
      }}
    >
      <span className="absolute inset-y-0 -left-1 w-2 transition-colors hover:bg-accent/40 focus-visible:bg-accent/40" />
    </div>
  );
}
