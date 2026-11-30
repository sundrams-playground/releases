import { createRoot, hydrateRoot } from 'react-dom/client';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import ArchiveApp from './ArchiveApp';

const root = document.getElementById('root')!;
const app = <ArchiveApp path={window.location.pathname} />;
if (root.hasChildNodes()) hydrateRoot(root, app);
else createRoot(root).render(app);
