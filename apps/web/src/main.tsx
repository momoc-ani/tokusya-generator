import { createRoot } from 'react-dom/client';
import './styles.css';
import './studio/procedural';
import App from './App';

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);