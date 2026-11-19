/** Shared bottom-right resize-corner glyph for free-form-sized nodes (Notes, Group) — pair
 * with an `@xyflow/react` `NodeResizeControl` positioned "bottom-right". */
export function ResizeCornerHandle({ color }: { color: string }) {
    return (
        <div className="notes-resizer-handle pointer-events-none">
            <svg
                width="20"
                height="20"
                viewBox="0 0 20 20"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="w-full h-full"
            >
                <path
                    d="M18 10 A 8 8 0 0 1 10 18"
                    stroke={color}
                    strokeWidth="3"
                    strokeLinecap="round"
                />
            </svg>
        </div>
    );
}
