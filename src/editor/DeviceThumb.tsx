import { memo, useMemo } from 'react';
import { instantiateSvg } from '../devices/registry';
import type { DeviceDefinition } from '../devices/types';

/** 機器の見た目（実物に近い SVG）の小さな絵。prefix は SVG の中の id を他と重ねないための接頭辞 */
export const DeviceThumb = memo(function DeviceThumb({ def, className, prefix = 'thumb' }: { def: DeviceDefinition; className: string; prefix?: string }) {
  const svg = useMemo(() => instantiateSvg(def, `${prefix}-${def.type}`), [def, prefix]);
  return <svg className={className} viewBox={`0 0 ${def.width} ${def.height}`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
});
