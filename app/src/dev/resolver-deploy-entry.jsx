import React from 'react';
import { createRoot } from 'react-dom/client';
import ResolverDeployPage from './ResolverDeployPage.jsx';

createRoot(document.getElementById('resolver-root')).render(
  <React.StrictMode>
    <ResolverDeployPage />
  </React.StrictMode>,
);
