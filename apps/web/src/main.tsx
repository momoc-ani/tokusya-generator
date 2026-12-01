import { createRoot } from 'react-dom/client';
import './styles.css';
import './studio/procedural';
import App from './App';
import { ShareView } from './components/ShareView';

/** /s/<token> 是只读分享页，其余路径走编辑工作台 */
const shareMatch = /^\/s\/([A-Za-z0-9_-]+)\/?$/.exec(window.location.pathname);

const root = document.getElementById('root');
if (root) createRoot(root).render(shareMatch ? <ShareView token={shareMatch[1]} /> : <App />);