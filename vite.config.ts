import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { localFolders } from './server/local-folders.ts';
import { localRepositories } from './server/local-repositories.ts';
import { agentSessions } from './server/agent-sessions.ts';
import { agentSkills } from './server/agent-skills.ts';
import { agentUsage, invalidateAgentUsage } from './server/agent-usage.ts';
import { agentMcp } from './server/agent-mcp.ts';
import { agentAuth } from './server/agent-auth.ts';

export default defineConfig({
  plugins: [react(), tailwindcss(), localFolders(), localRepositories(), agentSessions(), agentSkills(), agentUsage(), agentMcp(), agentAuth(invalidateAgentUsage)],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, cors: false },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, cors: false },
});
