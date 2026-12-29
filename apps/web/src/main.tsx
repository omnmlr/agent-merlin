import { createRoot } from 'react-dom/client';
import { App } from './App';
import { StagingSession } from './StagingSession';
import { HostedOwnerReviewSession } from './HostedOwnerReviewSession';
import './styles.css';

createRoot(document.getElementById('root')!).render(import.meta.env.MODE==='owner-review'?<HostedOwnerReviewSession/>:import.meta.env.MODE==='staging'?<StagingSession/>:<App/>);
