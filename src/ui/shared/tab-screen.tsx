import type { ReactNode } from 'react';

/**
 * A tab's two parts (DESIGN 7): what scrolls, and the foot that does not. The foot is beside the
 * scroll area, never in it, so scrolling cannot move it.
 */
export function TabScreen({ foot, children }: { foot?: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className="tab-scroll">
        <div className="app-body">{children}</div>
      </div>
      {foot ? (
        <div className="tab-foot">
          <div className="tab-foot-inner">{foot}</div>
        </div>
      ) : null}
    </>
  );
}

/**
 * Keeps the header and the foot as wide as the scroll area's content: they leave the room its
 * scroll bar takes, which differs by system and changes with the zoom (a zoom is a resize).
 */
export function followScrollbarWidth() {
  const measure = () => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;width:100px;overflow-y:scroll';
    document.body.append(probe);
    const width = probe.offsetWidth - probe.clientWidth;
    probe.remove();
    document.documentElement.style.setProperty('--scrollbar-width', `${width}px`);
  };
  measure();
  window.addEventListener('resize', measure);
}
