import { renderToString } from 'react-dom/server';
import ArchiveApp from './ArchiveApp';

export function render(path: string): string {
  return renderToString(<ArchiveApp path={path} />);
}
