(function () {
  'use strict';

  const providers = [
    { id: 'cloudflare', name: 'Cloudflare', monogram: 'CF', description: 'Zones, DNS, Workers, and Pages deployments.', featured: true },
    { id: 'github', name: 'GitHub', monogram: 'GH', description: 'Repositories and source-control automation.' },
    { id: 'google', name: 'Google', monogram: 'G', description: 'Google identity and cloud services.' },
    { id: 'microsoft', name: 'Microsoft', monogram: 'MS', description: 'Microsoft identity and cloud services.' },
    { id: 'supabase', name: 'Supabase', monogram: 'SB', description: 'Database and authentication services.' },
    { id: 'firebase', name: 'Firebase', monogram: 'FB', description: 'Firebase app and hosting services.' },
    { id: 'vercel', name: 'Vercel', monogram: 'V', description: 'Deployments and project status.' },
    { id: 'netlify', name: 'Netlify', monogram: 'N', description: 'Sites, builds, and deployments.' },
    { id: 'aws', name: 'AWS', monogram: 'AWS', description: 'Amazon Web Services account services.' },
    { id: 'mcp', name: 'MCP Servers', monogram: 'MCP', description: 'Model Context Protocol over Streamable HTTP.' },
    { id: 'custom-api', name: 'Custom API', monogram: 'API', description: 'Custom API connection (not configured).' },
  ];

  const state = {
    apiBase: 'http://127.0.0.1:8787',
    apiToken: '',
    connected: false,
    zones: [],
    toastTimer: null,
  };
  const byId = (id) => document.getElementById(id);
  const els = {
    apiStatus: byId('apiStatus'),
    menuToggle: byId('menuToggle'),
    menuDropdown: byId('menuDropdown'),
    sections: Array.from(document.querySelectorAll('[data-page]')),
    navLinks: Array.from(document.querySelectorAll('[data-section]')),
    offlineNotice: byId('offlineNotice'),
    toast: byId('toast'),
  };

  function showToast(message, isError) {
    els.toast.textContent = message;
    els.toast.classList.toggle('error', Boolean(isError));
    els.toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 4200);
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
  }

  function statusLabel(status) {
    const labels = {
      connected: 'Connected',
      verified: 'Verified',
      verification_failed: 'Verification Failed',
      failed: 'Failed',
      disconnected: 'Disconnected',
      partially_verified: 'Partially Verified',
      pending: 'Pending',
      not_configured: 'Not configured',
    };
    return labels[status] || 'Not configured';
  }

  function setApiStatus(online, message) {
    state.connected = online;
    els.apiStatus.classList.toggle('online', online);
    els.apiStatus.classList.toggle('offline', !online);
    els.apiStatus.classList.toggle('pending', false);
    els.apiStatus.lastChild.textContent = online ? ' Companion online' : ' Companion offline';
    byId('sidebarDot').classList.toggle('online', online);
    byId('sidebarDot').classList.toggle('offline', !online);
    byId('sidebarStatus').textContent = message || (online ? 'Companion service connected' : 'Companion service unavailable');
    els.offlineNotice.classList.toggle('hidden', online);
    if (!online) setCloudflareEnabled(false);
  }

  function normalizeApiBase(value) {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (!local || url.protocol !== 'http:') {
      throw new Error('This companion is local-only. Use an http://localhost or http://127.0.0.1 URL.');
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new Error('The companion URL cannot include credentials, a query, or a fragment.');
    }
    return url.toString().replace(/\/$/, '');
  }

  async function apiFetch(path, options = {}) {
    if (!state.apiToken) throw new Error('Configure the companion API token under API Configuration first.');
    const headers = { Authorization: `Bearer ${state.apiToken}`, ...(options.headers || {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${state.apiBase}${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
    });
    let payload;
    try {
      payload = await response.json();
    } catch (_error) {
      throw new Error(`Companion API returned an unreadable response (HTTP ${response.status}).`);
    }
    if (!response.ok) throw new Error(payload.error || `Companion API request failed (HTTP ${response.status}).`);
    return payload;
  }

  async function notifyIfEnabled(title, message) {
    try {
      const preferences = await window.CleanPageAPI.getLocalStorage('cleanpage_preferences_v1');
      if (preferences?.notifications) await window.CleanPageAPI.sendNotification(title, message);
    } catch (error) {
      showToast(`Could not send browser notification: ${error.message}`, true);
    }
  }

  async function testCompanion() {
    if (!state.apiToken) {
      setApiStatus(false);
      return false;
    }
    try {
      const response = await fetch(`${state.apiBase}/api/dashboard`, {
        headers: { Authorization: `Bearer ${state.apiToken}` },
        cache: 'no-store',
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || `Connection test returned HTTP ${response.status}.`);
      }
      setApiStatus(true);
      await Promise.all([loadDashboard(), loadConnections(), loadMcpServers()]);
      return true;
    } catch (error) {
      setApiStatus(false, error.message);
      byId('apiConfigMessage').textContent = error.message;
      return false;
    }
  }

  function setSection(section) {
    const knownSection = els.sections.some((item) => item.dataset.page === section) ? section : 'dashboard';
    els.sections.forEach((item) => item.classList.toggle('active', item.dataset.page === knownSection));
    els.navLinks.forEach((item) => item.classList.toggle('active', item.dataset.section === knownSection));
    els.menuDropdown.classList.add('hidden');
    els.menuToggle.setAttribute('aria-expanded', 'false');
    if (knownSection === 'dashboard' && state.connected) loadDashboard();
    if (knownSection === 'connections' && state.connected) loadConnections();
    if (knownSection === 'mcp' && state.connected) loadMcpServers();
    if (knownSection === 'history' && state.connected) loadHistory();
  }

  function makeActivityItem(entry) {
    const item = document.createElement('div');
    item.className = 'activity-item';
    const dot = document.createElement('i');
    dot.className = entry.status;
    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${entry.provider} · ${entry.operation.replaceAll('_', ' ')}`;
    const message = document.createElement('small');
    message.textContent = entry.message;
    copy.append(title, message);
    const time = document.createElement('time');
    time.textContent = formatDate(entry.created_at);
    item.append(dot, copy, time);
    return item;
  }

  async function loadDashboard() {
    if (!state.connected) return;
    try {
      const data = await apiFetch('/api/dashboard');
      byId('totalIntegrations').textContent = data.totals.integrations;
      byId('activeConnections').textContent = data.totals.activeConnections;
      byId('failedConnections').textContent = data.totals.failedConnections;
      byId('mcpServerCount').textContent = data.totals.mcpServers;
      byId('lastVerification').textContent = `Last verification: ${formatDate(data.lastVerificationAt)}`;
      const cfStatus = data.cloudflare.status;
      [byId('cloudflareStatus'), byId('cloudflarePageStatus')].forEach((badge) => {
        badge.className = `status-badge ${cfStatus}`;
        badge.textContent = statusLabel(cfStatus);
      });
      const summary = data.cloudflare.account
        ? `${data.cloudflare.account.name} · ${data.cloudflare.account.id}`
        : 'Connect an account to see zones, DNS records, Workers, and Pages deployments.';
      byId('cloudflareSummary').textContent = summary;
      setCloudflareEnabled(cfStatus === 'connected');
      byId('recentActivity').replaceChildren(
        ...(data.recentActivity.length
          ? data.recentActivity.slice(0, 5).map(makeActivityItem)
          : [Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No verification activity recorded yet.' })])
      );
      if (cfStatus === 'connected') {
        byId('disconnectCloudflare').disabled = false;
        byId('loadCloudflareServices').disabled = false;
        byId('loadWorkers').disabled = false;
        byId('loadPages').disabled = false;
        byId('addDnsRecord').disabled = !byId('zoneSelect').value;
        renderAccount(data.cloudflare.account, data.cloudflare.permissions);
      }
    } catch (error) {
      setApiStatus(false, error.message);
    }
  }

  function renderAccount(account, permissions) {
    if (!account) return;
    const box = byId('cfAccountDetails');
    box.classList.remove('hidden');
    const strong = document.createElement('strong');
    strong.textContent = `Account: ${account.name || 'Cloudflare'} (${account.id})`;
    const scope = document.createElement('div');
    scope.textContent = `Permission checks (read-only): ${(permissions || []).map((item) =>
      `${item.capability}: ${item.available ? 'available' : `unavailable${item.reason ? ` (${item.reason})` : ''}`}`
    ).join('; ') || 'No service permission tests completed.'} Write permissions are not inferred.`;
    box.replaceChildren(strong, scope);
  }

  async function loadConnections() {
    if (!state.connected) return;
    try {
      const result = await apiFetch('/api/connections');
      const dataById = new Map(result.connections.map((item) => [item.id, item]));
      const grid = byId('connectionGrid');
      grid.replaceChildren();
      for (const provider of providers) {
        const status = dataById.get(provider.id) || { status: 'not_configured', lastCheckedAt: null };
        const card = document.createElement('article');
        card.className = `connection-card${provider.featured ? ' featured' : ''}`;
        const header = document.createElement('div');
        header.className = 'connection-head';
        const icon = document.createElement('span');
        icon.className = 'integration-icon';
        icon.textContent = provider.monogram;
        const title = document.createElement('h3');
        title.textContent = provider.name;
        header.append(icon, title);
        const description = document.createElement('p');
        description.textContent = provider.description;
        const meta = document.createElement('div');
        meta.className = 'connection-meta';
        const badge = document.createElement('span');
        badge.className = `status-badge ${status.status}`;
        badge.textContent = statusLabel(status.status);
        const time = document.createElement('small');
        time.textContent = status.lastCheckedAt ? `Tested ${formatDate(status.lastCheckedAt)}` : 'Not tested';
        meta.append(badge, time);
        card.append(header, description, meta);
        const actions = document.createElement('div');
        actions.className = 'inline-actions';
        if (provider.id === 'cloudflare') {
          const manage = document.createElement('a');
          manage.className = 'text-link';
          manage.href = '#cloudflare';
          manage.textContent = status.status === 'connected' ? 'Manage →' : 'Connect →';
          actions.append(manage);
          if (status.status === 'connected') {
            const test = document.createElement('button');
            test.className = 'button secondary';
            test.textContent = 'Test connection';
            test.addEventListener('click', async () => {
              try {
                await apiFetch('/api/cloudflare/test', { method: 'POST', body: {} });
                showToast('Cloudflare connection test passed.');
                await loadConnections();
              } catch (error) {
                showToast(error.message, true);
                await Promise.all([loadDashboard(), loadConnections()]);
              }
            });
            const disconnect = document.createElement('button');
            disconnect.className = 'button danger';
            disconnect.textContent = 'Disconnect';
            disconnect.addEventListener('click', async () => {
              try {
                await apiFetch('/api/cloudflare/disconnect', { method: 'POST', body: {} });
                byId('cfAccountDetails').classList.add('hidden');
                showToast('Cloudflare credentials removed.');
                await Promise.all([loadDashboard(), loadConnections()]);
              } catch (error) {
                showToast(error.message, true);
              }
            });
            actions.append(test, disconnect);
          }
        } else if (provider.id === 'mcp') {
          const manage = document.createElement('a');
          manage.className = 'text-link';
          manage.href = '#mcp';
          manage.textContent = status.status === 'connected' ? 'Manage →' : 'Configure →';
          actions.append(manage);
          if (status.status === 'connected') {
            const test = document.createElement('button');
            test.className = 'button secondary';
            test.textContent = 'Test connections';
            test.addEventListener('click', async () => {
              try {
                const { servers } = await apiFetch('/api/mcp/servers');
                await Promise.all(servers.filter((server) => server.status === 'connected').map((server) =>
                  apiFetch(`/api/mcp/servers/${encodeURIComponent(server.id)}/test`, { method: 'POST' })
                ));
                showToast('All connected MCP servers passed their tests.');
                await loadConnections();
              } catch (error) {
                showToast(error.message, true);
                await loadConnections();
              }
            });
            actions.append(test);
          }
        } else {
          const unavailable = document.createElement('button');
          unavailable.className = 'button secondary';
          unavailable.textContent = 'Connect unavailable';
          unavailable.disabled = true;
          actions.append(unavailable);
        }
        card.append(actions);
        grid.append(card);
      }
    } catch (error) {
      showToast(error.message, true);
    }
  }

  async function loadHistory() {
    if (!state.connected) return;
    try {
      const { entries } = await apiFetch('/api/verification/history');
      const list = byId('historyList');
      list.replaceChildren();
      if (!entries.length) {
        list.textContent = 'No verification activity recorded yet.';
        return;
      }
      for (const entry of entries) {
        const row = document.createElement('div');
        row.className = 'history-row';
        const time = document.createElement('time');
        time.textContent = formatDate(entry.created_at);
        const label = document.createElement('div');
        const badge = document.createElement('span');
        badge.className = `status-badge ${entry.status}`;
        badge.textContent = statusLabel(entry.status);
        const operation = document.createElement('strong');
        operation.textContent = `${entry.provider} · ${entry.operation.replaceAll('_', ' ')}`;
        label.append(badge, operation);
        const message = document.createElement('div');
        const text = document.createElement('p');
        text.textContent = entry.message;
        message.append(text);
        row.append(time, label, message);
        list.append(row);
      }
    } catch (error) {
      showToast(error.message, true);
    }
  }

  function setCloudflareEnabled(enabled) {
    ['testCloudflare', 'disconnectCloudflare', 'loadCloudflareServices', 'loadWorkers', 'loadPages']
      .forEach((id) => { byId(id).disabled = !enabled; });
    byId('addDnsRecord').disabled = !enabled || !byId('zoneSelect').value;
  }

  async function loadCloudflareServices() {
    try {
      const result = await apiFetch('/api/cloudflare/zones');
      state.zones = result.zones;
      const select = byId('zoneSelect');
      select.replaceChildren(new Option('Select a zone', ''));
      for (const zone of state.zones) select.add(new Option(`${zone.name} · ${zone.status}`, zone.id));
      byId('addDnsRecord').disabled = true;
      const connection = await apiFetch('/api/cloudflare/test', { method: 'POST', body: {} });
      renderAccount(connection.account, connection.permissions);
      showToast(`Loaded ${state.zones.length} Cloudflare zone${state.zones.length === 1 ? '' : 's'}.`);
    } catch (error) {
      showToast(error.message, true);
    }
  }

  function appendList(container, entries, renderEntry) {
    container.replaceChildren();
    if (!entries.length) {
      container.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No items available.' }));
      return;
    }
    for (const entry of entries) container.append(renderEntry(entry));
  }

  function makeLiveItem(title, detail) {
    const item = document.createElement('div');
    item.className = 'live-item';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const small = document.createElement('small');
    small.textContent = detail;
    item.append(strong, small);
    return item;
  }

  async function loadDnsRecords() {
    const zoneId = byId('zoneSelect').value;
    if (!zoneId) return;
    try {
      const { records } = await apiFetch(`/api/cloudflare/zones/${encodeURIComponent(zoneId)}/dns`);
      appendList(byId('dnsRecords'), records, (record) =>
        makeLiveItem(`${record.type} · ${record.name}`, `${record.content} · ${record.proxied ? 'Proxied' : 'DNS only'} · TTL ${record.ttl}`)
      );
      byId('addDnsRecord').disabled = !state.connected;
    } catch (error) {
      showToast(error.message, true);
    }
  }

  async function loadWorkers() {
    try {
      const { workers } = await apiFetch('/api/cloudflare/workers');
      appendList(byId('workersList'), workers, (worker) => makeLiveItem(worker.id, `Modified ${formatDate(worker.modifiedOn)}`));
    } catch (error) {
      showToast(error.message, true);
    }
  }

  function renderDeployment(deployment) {
    return makeLiveItem(deployment.environment || 'Deployment', `${deployment.status || 'Status pending'} · ${deployment.url || deployment.id}`);
  }

  async function monitorDeployments(projectName, container) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      try {
        const { deployments } = await apiFetch(`/api/cloudflare/pages/${encodeURIComponent(projectName)}/deployments`);
        appendList(container, deployments.slice(0, 5), renderDeployment);
        const newest = deployments[0];
        if (newest && ['success', 'failure', 'canceled', 'skipped'].includes(String(newest.status).toLowerCase())) return;
      } catch (error) {
        showToast(error.message, true);
        return;
      }
    }
  }

  async function loadPages() {
    try {
      const { projects } = await apiFetch('/api/cloudflare/pages');
      const container = byId('pagesList');
      container.replaceChildren();
      if (!projects.length) {
        container.textContent = 'No Cloudflare Pages projects found.';
        return;
      }
      for (const project of projects) {
        const item = document.createElement('div');
        item.className = 'live-item';
        const title = document.createElement('strong');
        title.textContent = project.name;
        const detail = document.createElement('small');
        detail.textContent = `${project.subdomain || ''} · Production branch: ${project.productionBranch || 'not set'}`;
        const actions = document.createElement('div');
        actions.className = 'inline-actions';
        const deploymentsButton = document.createElement('button');
        deploymentsButton.className = 'text-button';
        deploymentsButton.textContent = 'Deployments';
        deploymentsButton.addEventListener('click', async () => {
          const data = await apiFetch(`/api/cloudflare/pages/${encodeURIComponent(project.name)}/deployments`);
          appendList(item, data.deployments, renderDeployment);
        });
        const deployButton = document.createElement('button');
        deployButton.className = 'text-button';
        deployButton.textContent = 'Deploy branch';
        deployButton.addEventListener('click', async () => {
          const branch = window.prompt('Branch to deploy:');
          if (!branch) return;
          try {
            const result = await apiFetch(`/api/cloudflare/pages/${encodeURIComponent(project.name)}/deployments`, {
              method: 'POST',
              body: { branch },
            });
            showToast(`Deployment ${result.deployment.id} started. Monitoring status…`);
            await monitorDeployments(project.name, container);
          } catch (error) {
            showToast(error.message, true);
          }
        });
        actions.append(deploymentsButton, deployButton);
        item.append(title, detail, actions);
        container.append(item);
      }
    } catch (error) {
      showToast(error.message, true);
    }
  }

  function renderMcpServer(server) {
    const card = document.createElement('article');
    card.className = 'server-card';
    const head = document.createElement('div');
    head.className = 'server-head';
    const identity = document.createElement('div');
    const title = document.createElement('h3');
    title.textContent = server.name;
    const endpoint = document.createElement('div');
    endpoint.className = 'server-endpoint';
    endpoint.textContent = server.endpoint;
    identity.append(title, endpoint);
    const actions = document.createElement('div');
    actions.className = 'inline-actions';
    const status = document.createElement('span');
    status.className = `status-badge ${server.status}`;
    status.textContent = statusLabel(server.status);
    actions.append(status);
    if (server.status !== 'connected') {
      const test = document.createElement('button');
      test.className = 'button secondary';
      test.textContent = 'Test / reconnect';
      test.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/mcp/servers/${encodeURIComponent(server.id)}/test`, { method: 'POST' });
          showToast(`${server.name} passed its MCP handshake and capability test.`);
          await loadMcpServers();
        } catch (error) {
          showToast(error.message, true);
        }
      });
      actions.append(test);
    }
    const disconnect = document.createElement('button');
    disconnect.className = 'button danger';
    disconnect.textContent = server.status === 'connected' ? 'Disconnect' : 'Remove';
    disconnect.addEventListener('click', async () => {
      try {
        if (server.status === 'connected') {
          await apiFetch(`/api/mcp/servers/${encodeURIComponent(server.id)}/disconnect`, { method: 'POST' });
          showToast(`${server.name} disconnected.`);
        } else {
          await apiFetch(`/api/mcp/servers/${encodeURIComponent(server.id)}`, { method: 'DELETE' });
          showToast(`${server.name} configuration removed.`);
        }
        await loadMcpServers();
      } catch (error) {
        showToast(error.message, true);
      }
    });
    actions.append(disconnect);
    head.append(identity, actions);
    const trustLabel = document.createElement('label');
    trustLabel.className = 'check-row';
    const trustControl = document.createElement('input');
    trustControl.type = 'checkbox';
    trustControl.checked = Boolean(server.trustVerify);
    trustControl.setAttribute('aria-label', `Trust ${server.name} to run verify_site`);
    trustControl.addEventListener('change', async () => {
      try {
        await apiFetch(`/api/mcp/servers/${encodeURIComponent(server.id)}/trust`, {
          method: 'POST',
          body: { trustVerify: trustControl.checked },
        });
        showToast(trustControl.checked
          ? `${server.name} may now run verify_site during cross-verification.`
          : `Cross-verification consent removed for ${server.name}.`);
        await loadMcpServers();
      } catch (error) {
        trustControl.checked = !trustControl.checked;
        showToast(error.message, true);
      }
    });
    const trustCopy = document.createElement('span');
    trustCopy.textContent = 'Allow this server to run verify_site during cross-verification';
    trustLabel.append(trustControl, trustCopy);
    const capabilities = document.createElement('div');
    capabilities.className = 'server-capabilities';
    for (const [heading, entries, key] of [
      ['Tools', server.tools || [], 'name'],
      ['Resources', server.resources || [], 'uri'],
    ]) {
      const column = document.createElement('div');
      const label = document.createElement('h4');
      label.textContent = `${heading} (${entries.length})`;
      column.append(label);
      for (const entry of entries) {
        const line = document.createElement('p');
        line.textContent = entry[key];
        column.append(line);
      }
      if (!entries.length) {
        const empty = document.createElement('p');
        empty.textContent = `No ${heading.toLowerCase()} reported.`;
        column.append(empty);
      }
      capabilities.append(column);
    }
    card.append(head, trustLabel, capabilities);
    if (server.error) {
      const error = document.createElement('p');
      error.className = 'server-error';
      error.textContent = server.error;
      card.append(error);
    }
    return card;
  }

  async function loadMcpServers() {
    if (!state.connected) return;
    try {
      const { servers } = await apiFetch('/api/mcp/servers');
      const connectedCount = servers.filter((server) => server.status === 'connected').length;
      const summary = byId('mcpConnectionSummary');
      summary.className = `status-badge ${connectedCount ? 'connected' : 'pending'}`;
      summary.textContent = `${connectedCount} connected · ${servers.length} configured`;
      const list = byId('mcpServerList');
      list.replaceChildren();
      if (!servers.length) {
        list.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'No MCP servers configured.' }));
      } else {
        servers.forEach((server) => list.append(renderMcpServer(server)));
      }
    } catch (error) {
      showToast(error.message, true);
    }
  }

  async function savePreferences() {
    const preferences = {
      theme: byId('themePreference').value,
      language: byId('languagePreference').value,
      notifications: byId('notificationsPreference').checked,
    };
    await window.CleanPageAPI.setLocalStorage('cleanpage_preferences_v1', preferences);
    document.body.classList.toggle('deep-theme', preferences.theme === 'deep');
    showToast('Preferences saved on this browser.');
  }

  function init() {
    document.querySelectorAll('a[href^="#"]').forEach((link) => {
      link.addEventListener('click', (event) => {
        const section = link.getAttribute('href').slice(1);
        if (els.sections.some((item) => item.dataset.page === section)) {
          event.preventDefault();
          history.replaceState(null, '', `#${section}`);
          setSection(section);
        }
      });
    });
    window.addEventListener('hashchange', () => setSection(location.hash.slice(1)));
    setSection(location.hash.slice(1) || 'dashboard');
    els.menuToggle.addEventListener('click', () => {
      const isExpanded = els.menuToggle.getAttribute('aria-expanded') === 'true';
      els.menuToggle.setAttribute('aria-expanded', String(!isExpanded));
      els.menuDropdown.classList.toggle('hidden', isExpanded);
      if (!isExpanded) els.menuDropdown.querySelector('a')?.focus();
    });
    els.menuDropdown.addEventListener('focusout', (event) => {
      if (!event.relatedTarget?.closest?.('.menu-wrap')) {
        els.menuDropdown.classList.add('hidden');
        els.menuToggle.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.menu-wrap')) {
        els.menuDropdown.classList.add('hidden');
        els.menuToggle.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !els.menuDropdown.classList.contains('hidden')) {
        els.menuDropdown.classList.add('hidden');
        els.menuToggle.setAttribute('aria-expanded', 'false');
        els.menuToggle.focus();
      }
      if (event.key === 'ArrowDown' && document.activeElement === els.menuToggle) {
        event.preventDefault();
        els.menuDropdown.classList.remove('hidden');
        els.menuToggle.setAttribute('aria-expanded', 'true');
        els.menuDropdown.querySelector('a')?.focus();
      }
    });

    byId('apiConfigForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        state.apiBase = normalizeApiBase(byId('apiBaseUrl').value.trim());
        state.apiToken = byId('apiAdminToken').value.trim();
        if (state.apiToken.length < 32) throw new Error('Companion access token must contain at least 32 characters.');
        byId('apiConfigMessage').textContent = 'Testing authenticated companion API…';
        const online = await testCompanion();
        if (online) {
          byId('apiConfigMessage').textContent = 'Authenticated. The access token remains in extension-session memory and clears when the browser closes or the extension reloads.';
          await window.CleanPageAPI.setSessionStorage('cleanpage_companion_session_v1', {
            baseUrl: state.apiBase,
            token: state.apiToken,
          });
          showToast('Companion API connection verified.');
        } else {
          state.apiToken = '';
          await window.CleanPageAPI.setSessionStorage('cleanpage_companion_session_v1', null);
        }
      } catch (error) {
        state.apiToken = '';
        await window.CleanPageAPI.setSessionStorage('cleanpage_companion_session_v1', null);
        setApiStatus(false, error.message);
        byId('apiConfigMessage').textContent = error.message;
        showToast(error.message, true);
      }
    });

    byId('cloudflareForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const apiToken = byId('cfApiToken').value;
      byId('cfTestMessage').textContent = 'Testing Cloudflare token and account access…';
      try {
        const result = await apiFetch('/api/cloudflare/connect', {
          method: 'POST',
          body: { accountId: byId('cfAccountId').value.trim(), apiToken },
        });
        byId('cfApiToken').value = '';
        byId('cfTestMessage').textContent = `Verified ${result.tokenStatus} token at ${formatDate(result.lastCheckedAt)}.`;
        renderAccount(result.account, result.permissions);
        await notifyIfEnabled('Cloudflare connected', `Verified account ${result.account.name}.`);
        setCloudflareEnabled(true);
        showToast('Cloudflare account connection verified.');
        await Promise.all([loadDashboard(), loadConnections()]);
      } catch (error) {
        byId('cfTestMessage').textContent = error.message;
        byId('cfApiToken').value = '';
        showToast(error.message, true);
        await Promise.all([loadDashboard(), loadConnections()]);
        await notifyIfEnabled('Cloudflare connection failed', error.message);
      }
    });
    byId('testCloudflare').addEventListener('click', async () => {
      try {
        const result = await apiFetch('/api/cloudflare/test', { method: 'POST', body: {} });
        renderAccount(result.account, result.permissions);
        showToast('Cloudflare connection test passed.');
        await loadDashboard();
      } catch (error) {
        showToast(error.message, true);
        await loadDashboard();
      }
    });
    byId('disconnectCloudflare').addEventListener('click', async () => {
      try {
        await apiFetch('/api/cloudflare/disconnect', { method: 'POST', body: {} });
        byId('cfAccountDetails').classList.add('hidden');
        setCloudflareEnabled(false);
        showToast('Cloudflare credentials removed.');
        await Promise.all([loadDashboard(), loadConnections()]);
      } catch (error) {
        showToast(error.message, true);
      }
    });
    byId('loadCloudflareServices').addEventListener('click', loadCloudflareServices);
    byId('zoneSelect').addEventListener('change', () => {
      byId('addDnsRecord').disabled = !byId('zoneSelect').value;
      loadDnsRecords();
    });
    byId('dnsForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const zoneId = byId('zoneSelect').value;
      if (!zoneId) return showToast('Select a Cloudflare zone first.', true);
      try {
        const result = await apiFetch(`/api/cloudflare/zones/${encodeURIComponent(zoneId)}/dns`, {
          method: 'POST',
          body: {
            type: byId('dnsType').value,
            name: byId('dnsName').value.trim(),
            content: byId('dnsContent').value.trim(),
            proxied: byId('dnsProxied').checked,
          },
        });
        byId('dnsMessage').textContent = `Record ${result.record.name} ${statusLabel(result.verificationStatus)} after read-back.`;
        showToast(`DNS change ${statusLabel(result.verificationStatus).toLowerCase()}.`);
        await notifyIfEnabled('Cloudflare DNS change', byId('dnsMessage').textContent);
        await loadDnsRecords();
        await loadHistory();
      } catch (error) {
        byId('dnsMessage').textContent = error.message;
        showToast(error.message, true);
        await loadHistory();
      }
    });
    byId('loadWorkers').addEventListener('click', loadWorkers);
    byId('loadPages').addEventListener('click', loadPages);
    byId('mcpForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const authToken = byId('mcpToken').value;
      byId('mcpFormMessage').textContent = 'Connecting and listing MCP tools and resources…';
      try {
        const { server } = await apiFetch('/api/mcp/servers', {
          method: 'POST',
          body: {
            name: byId('mcpName').value.trim(),
            transport: byId('mcpTransport').value,
            endpoint: byId('mcpEndpoint').value.trim(),
            authToken,
            trustVerify: byId('mcpTrustVerify').checked,
          },
        });
        byId('mcpToken').value = '';
        byId('mcpForm').reset();
        byId('mcpFormMessage').textContent = `MCP initialize handshake and capability test passed at ${formatDate(server.lastCheckedAt)}.`;
        showToast('MCP server connected and tested.');
        await notifyIfEnabled('MCP server connected', `${server.name} passed its connection test.`);
        await Promise.all([loadMcpServers(), loadDashboard(), loadConnections()]);
      } catch (error) {
        byId('mcpToken').value = '';
        byId('mcpFormMessage').textContent = error.message;
        showToast(error.message, true);
      }
    });
    byId('refreshDashboard').addEventListener('click', loadDashboard);
    byId('refreshConnections').addEventListener('click', loadConnections);
    byId('refreshHistory').addEventListener('click', loadHistory);
    byId('savePreferences').addEventListener('click', savePreferences);
    window.CleanPageAPI.getLocalStorage('cleanpage_preferences_v1').then((preferences) => {
      if (!preferences) return;
      byId('themePreference').value = preferences.theme || 'dark';
      byId('languagePreference').value = preferences.language || 'en';
      byId('notificationsPreference').checked = Boolean(preferences.notifications);
      document.body.classList.toggle('deep-theme', preferences.theme === 'deep');
    }).catch((error) => showToast(`Could not load preferences: ${error.message}`, true));
    window.CleanPageAPI.getSessionStorage('cleanpage_companion_session_v1').then(async (session) => {
      if (!session?.baseUrl || !session?.token) return;
      state.apiBase = session.baseUrl;
      state.apiToken = session.token;
      byId('apiBaseUrl').value = session.baseUrl;
      byId('apiAdminToken').value = session.token;
      byId('apiConfigMessage').textContent = 'Testing saved extension-session credentials…';
      await testCompanion();
    }).catch((error) => showToast(`Could not load companion session: ${error.message}`, true));
    setApiStatus(false);
  }

  init();
})();
