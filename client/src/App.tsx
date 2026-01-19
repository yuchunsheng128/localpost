import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { invoke } from '@tauri-apps/api/core';
import { Send, Plus, Folder, Trash2, Check, AlertCircle, FolderPlus, Sun, Moon, Upload, Settings, X, Globe, Copy, Terminal } from 'lucide-react';

interface ApiRequest {
  id: string;
  name: string;
  method: string;
  url: string;
  headers: { key: string; value: string }[];
  body: string;
}

interface ApiGroup {
  id: string;
  name: string;
  requests: ApiRequest[];
}

interface EnvVariable {
  key: string;
  value: string;
}

interface Environment {
  id: string;
  name: string;
  variables: EnvVariable[];
}

const App: React.FC = () => {
  const [groups, setGroups] = useState<ApiGroup[]>(() => {
    const saved = localStorage.getItem('api-groups');
    return saved ? JSON.parse(saved) : [{ id: 'default', name: 'My Collection', requests: [] }];
  });

  const [activeRequest, setActiveRequest] = useState<ApiRequest>({
    id: Date.now().toString(),
    name: 'New Request',
    method: 'GET',
    url: '',
    headers: [{ key: 'Content-Type', value: 'application/json' }],
    body: '',
  });

  const [selectedGroupId, setSelectedGroupId] = useState<string>(groups[0].id);
  const [response, setResponse] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  
  const [environments, setEnvironments] = useState<Environment[]>(() => {
    const saved = localStorage.getItem('environments');
    return saved ? JSON.parse(saved) : [{ id: 'no-env', name: 'No Environment', variables: [] }];
  });
  const [activeEnvId, setActiveEnvId] = useState<string>(() => {
    return localStorage.getItem('active-env-id') || 'no-env';
  });
  const [isEnvModalOpen, setIsEnvModalOpen] = useState(false);
  const [isAddingGroup, setIsAddingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('theme');
    return (saved as 'light' | 'dark') || 'dark';
  });

  useEffect(() => {
    localStorage.setItem('theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('environments', JSON.stringify(environments));
  }, [environments]);

  useEffect(() => {
    localStorage.setItem('active-env-id', activeEnvId);
  }, [activeEnvId]);

  useEffect(() => {
    localStorage.setItem('api-groups', JSON.stringify(groups));
  }, [groups]);

  const resolveVariables = (str: string) => {
    const activeEnv = environments.find(e => e.id === activeEnvId);
    if (!activeEnv) return str;
    
    let resolved = str;
    activeEnv.variables.forEach(v => {
      if (v.key) {
        const regex = new RegExp(`{{${v.key}}}`, 'g');
        resolved = resolved.replace(regex, v.value);
      }
    });
    return resolved;
  };

  const stripComments = (str: string) => {
    // Remove single-line comments // ...
    // This regex is a bit simple but usually works for JSON unless // is in a string
    // A more robust way would be to parse the string character by character
    return str.replace(/\/\/.*$/gm, '');
  };

  const validateJson = (val: string) => {
    if (!val) {
      setJsonError(null);
      return true;
    }
    try {
      JSON.parse(stripComments(val));
      setJsonError(null);
      return true;
    } catch (e: any) {
      setJsonError(e.message);
      return false;
    }
  };

  const handleSend = async () => {
    if (activeRequest.body && !validateJson(activeRequest.body)) return;
    
    setLoading(true);
    setResponse(null);
    try {
      const resolvedUrl = resolveVariables(activeRequest.url);
      const resolvedBody = resolveVariables(stripComments(activeRequest.body));
      
      const headersObj = activeRequest.headers.reduce((acc, curr) => {
        if (curr.key) {
          acc[resolveVariables(curr.key)] = resolveVariables(curr.value);
        }
        return acc;
      }, {} as any);

      let responseData;
      // @ts-ignore
      if (window.__TAURI_INTERNALS__) {
        responseData = await invoke('proxy_request', {
          req: {
            method: activeRequest.method,
            url: resolvedUrl,
            headers: headersObj,
            data: resolvedBody ? JSON.parse(resolvedBody) : null,
          }
        });
      } else {
        const res = await axios.post('http://localhost:3001/api/proxy', {
          method: activeRequest.method,
          url: resolvedUrl,
          headers: headersObj,
          data: resolvedBody ? JSON.parse(resolvedBody) : undefined,
        });
        responseData = res.data;
      }
      setResponse(responseData);
    } catch (err: any) {
      setResponse({ 
        status: err.response?.status || 500,
        statusText: err.response?.statusText || 'Error',
        data: err.response?.data?.error || err.message 
      });
    } finally {
      setLoading(false);
    }
  };

  const saveRequest = () => {
    const newGroups = groups.map(group => ({
      ...group,
      requests: group.requests.filter(r => r.id !== activeRequest.id)
    }));

    const groupIndex = newGroups.findIndex(g => g.id === selectedGroupId);
    if (groupIndex === -1) return;

    newGroups[groupIndex].requests.push({ ...activeRequest });
    setGroups(newGroups);
  };

  const addGroup = () => {
    setNewGroupName('');
    setIsAddingGroup(true);
  };

  const handleAddGroup = () => {
    if (newGroupName.trim()) {
      const newGroup = { id: Date.now().toString(), name: newGroupName.trim(), requests: [] };
      setGroups([...groups, newGroup]);
      setSelectedGroupId(newGroup.id);
      setNewGroupName('');
      setIsAddingGroup(false);
    }
  };

  const deleteGroup = (id: string) => {
    if (confirm('Delete this group and all its requests?')) {
      setGroups(groups.filter(g => g.id !== id));
    }
  };

  const duplicateRequest = (groupId: string, request: ApiRequest) => {
    const newGroups = [...groups];
    const groupIndex = newGroups.findIndex(g => g.id === groupId);
    if (groupIndex === -1) return;

    const newRequest = {
      ...request,
      id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
      name: `${request.name} (Copy)`
    };

    newGroups[groupIndex].requests.push(newRequest);
    setGroups(newGroups);
    setActiveRequest(newRequest);
    setSelectedGroupId(groupId);
  };

  const copyAsCurl = () => {
    const resolvedUrl = resolveVariables(activeRequest.url);
    const resolvedBody = resolveVariables(activeRequest.body);
    
    let curl = `curl -X ${activeRequest.method} "${resolvedUrl}"`;
    
    activeRequest.headers.forEach(h => {
      if (h.key) {
        curl += ` \\\n  -H "${resolveVariables(h.key)}: ${resolveVariables(h.value)}"`;
      }
    });
    
    if (resolvedBody && activeRequest.method !== 'GET') {
      // Escape single quotes in body for shell
      const escapedBody = resolvedBody.replace(/'/g, "'\\''");
      curl += ` \\\n  -d '${escapedBody}'`;
    }
    
    navigator.clipboard.writeText(curl);
    alert('cURL command copied to clipboard!');
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const content = JSON.parse(event.target?.result as string);
        
        // Basic Postman v2.1 collection parsing
        if (content.info && content.item) {
          const newRequests: ApiRequest[] = [];
          
          const flattenItems = (items: any[]) => {
            items.forEach(item => {
              if (item.request) {
                const req = item.request;
                newRequests.push({
                  id: Math.random().toString(36).substr(2, 9),
                  name: item.name || 'Imported Request',
                  method: req.method || 'GET',
                  url: typeof req.url === 'string' ? req.url : req.url?.raw || '',
                  headers: (req.header || []).map((h: any) => ({
                    key: h.key || '',
                    value: h.value || ''
                  })),
                  body: req.body?.raw || ''
                });
              }
              if (item.item) {
                flattenItems(item.item);
              }
            });
          };

          flattenItems(content.item);

          const newGroup: ApiGroup = {
            id: Date.now().toString(),
            name: content.info.name || 'Imported Collection',
            requests: newRequests
          };

          setGroups([...groups, newGroup]);
          setSelectedGroupId(newGroup.id);
          alert(`Successfully imported ${newRequests.length} requests from "${newGroup.name}"`);
        } else {
          alert('Invalid Postman collection format. Please ensure it is a v2.1 JSON export.');
        }
      } catch (err) {
        console.error('Import error:', err);
        alert('Failed to parse Postman collection. Please check the file.');
      }
    };
    reader.readAsText(file);
    // Reset file input
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const target = e.target as HTMLTextAreaElement;
    const { selectionStart, selectionEnd, value } = target;

    if (e.key === 'Tab') {
      e.preventDefault();
      const newValue = value.substring(0, selectionStart) + '  ' + value.substring(selectionEnd);
      setActiveRequest({ ...activeRequest, body: newValue });
      
      // Reset cursor position after state update
      setTimeout(() => {
        target.selectionStart = target.selectionEnd = selectionStart + 2;
      }, 0);
    }

    // Auto-close pairs
    const pairs: Record<string, string> = { '{': '}', '[': ']', '"': '"', "'": "'" };
    if (pairs[e.key]) {
      e.preventDefault();
      const newValue = value.substring(0, selectionStart) + e.key + pairs[e.key] + value.substring(selectionEnd);
      setActiveRequest({ ...activeRequest, body: newValue });
      
      setTimeout(() => {
        target.selectionStart = target.selectionEnd = selectionStart + 1;
      }, 0);
    }
  };

  const highlightJson = (code: string) => {
    if (!code) return '';
    const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return escaped.replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?|\/\/.*$)/gm,
      (match) => {
        let cls = 'text-blue-600 dark:text-blue-400'; 
        if (match.startsWith('//')) {
          cls = 'text-gray-400 dark:text-gray-500 italic'; 
        } else if (match.startsWith('"')) {
          if (match.endsWith(':')) {
            cls = 'text-purple-600 dark:text-purple-400 font-bold'; 
          } else {
            cls = 'text-green-600 dark:text-green-400'; 
          }
        } else if (/true|false/.test(match)) {
          cls = 'text-orange-600 dark:text-orange-400'; 
        } else if (match === 'null') {
          cls = 'text-gray-500'; 
        }
        return `<span class="${cls}">${match}</span>`;
      }
    );
  };

  const preRef = useRef<HTMLPreElement>(null);
  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (preRef.current) {
      preRef.current.scrollTop = e.currentTarget.scrollTop;
      preRef.current.scrollLeft = e.currentTarget.scrollLeft;
    }
  };

  return (
    <div className={`flex h-screen ${theme === 'dark' ? 'dark' : ''} bg-white dark:bg-gray-900 text-gray-900 dark:text-white font-sans overflow-hidden`}>
      {/* Sidebar */}
      <div className="w-64 border-r border-gray-200 dark:border-gray-700 p-4 flex flex-col shrink-0">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Send size={20} className="text-blue-500" />
            LocalPost
          </h1>
          <div className="flex gap-1">
            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={handleImport} 
              accept=".json" 
              className="hidden" 
            />
            <button 
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              className="p-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button 
              onClick={() => fileInputRef.current?.click()}
              className="p-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
              title="Import Postman Collection"
            >
              <Upload size={18} />
            </button>
            <button 
              onClick={addGroup}
              className="p-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
              title="New Group"
            >
              <FolderPlus size={18} />
            </button>
            <button 
              onClick={() => setActiveRequest({
                id: Date.now().toString(),
                name: 'New Request',
                method: 'GET',
                url: '',
                headers: [{ key: 'Content-Type', value: 'application/json' }],
                body: '',
              })}
              className="p-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
              title="New Request"
            >
              <Plus size={20} />
            </button>
          </div>
        </div>
        
        <div className="flex-1 overflow-y-auto">
          {/* Environments Selector */}
          <div className="mb-6 p-2 bg-gray-50 dark:bg-gray-800 rounded border border-gray-200 dark:border-gray-700">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-gray-500 uppercase flex items-center gap-1">
                <Globe size={12} /> Environment
              </span>
              <button 
                onClick={() => setIsEnvModalOpen(true)}
                className="text-gray-400 hover:text-blue-500"
                title="Manage Environments"
              >
                <Settings size={14} />
              </button>
            </div>
            <select 
              value={activeEnvId}
              onChange={(e) => setActiveEnvId(e.target.value)}
              className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm outline-none focus:border-blue-500"
            >
              {environments.map(env => (
                <option key={env.id} value={env.id}>{env.name}</option>
              ))}
            </select>
          </div>

          {isAddingGroup && (
            <div className="mb-4 p-2 bg-gray-50 dark:bg-gray-800 rounded border border-blue-500">
              <input
                autoFocus
                placeholder="Group Name"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddGroup();
                  if (e.key === 'Escape') {
                    setIsAddingGroup(false);
                    setNewGroupName('');
                  }
                }}
                className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm mb-2 outline-none focus:border-blue-500"
              />
              <div className="flex justify-end gap-2">
                <button 
                  onClick={() => { setIsAddingGroup(false); setNewGroupName(''); }}
                  className="text-xs text-gray-500 hover:text-gray-700"
                >
                  Cancel
                </button>
                <button 
                  onClick={handleAddGroup}
                  className="text-xs bg-blue-600 text-white px-2 py-1 rounded hover:bg-blue-700"
                >
                  Create
                </button>
              </div>
            </div>
          )}

          {groups.map(group => (
            <div key={group.id} className="mb-4">
              <div className="flex items-center justify-between text-gray-500 dark:text-gray-400 mb-2 font-medium">
                <span className="flex items-center gap-2 truncate">
                  <Folder size={16} />
                  {group.name}
                </span>
                {group.id !== 'default' && (
                  <button onClick={() => deleteGroup(group.id)} className="hover:text-red-500 dark:hover:text-red-400">
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
              <div className="ml-4 space-y-1">
                {group.requests.map(req => (
                  <div 
                    key={req.id}
                    onClick={() => {
                      setActiveRequest(req);
                      setSelectedGroupId(group.id);
                    }}
                    className={`cursor-pointer p-2 rounded text-sm flex justify-between items-center ${activeRequest.id === req.id ? 'bg-blue-600 text-white' : 'hover:bg-gray-100 dark:hover:bg-gray-800'}`}
                  >
                    <span className="truncate mr-2">
                      <span className={`text-[10px] font-bold mr-2 w-8 inline-block ${
                        req.method === 'GET' ? 'text-green-600 dark:text-green-400' : 
                        req.method === 'POST' ? 'text-yellow-600 dark:text-yellow-400' : 
                        req.method === 'PUT' ? 'text-blue-600 dark:text-blue-400' :
                        req.method === 'DELETE' ? 'text-red-600 dark:text-red-400' :
                        'text-gray-500 dark:text-gray-400'
                      }`}>{req.method}</span>
                      {req.name}
                    </span>
                    <div className="flex gap-1">
                      <button onClick={(e) => {
                        e.stopPropagation();
                        duplicateRequest(group.id, req);
                      }} className="text-gray-400 hover:text-blue-500">
                        <Copy size={12} />
                      </button>
                      <button onClick={(e) => {
                        e.stopPropagation();
                        const newGroups = [...groups];
                        const gIdx = newGroups.findIndex(g => g.id === group.id);
                        newGroups[gIdx].requests = newGroups[gIdx].requests.filter(r => r.id !== req.id);
                        setGroups(newGroups);
                      }} className="text-gray-400 hover:text-red-500 dark:hover:text-red-400">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
                {group.requests.length === 0 && (
                  <div className="text-xs text-gray-400 dark:text-gray-600 italic ml-2">No requests yet</div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Request Header */}
        <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex gap-2">
          <select 
            value={activeRequest.method}
            onChange={(e) => setActiveRequest({...activeRequest, method: e.target.value})}
            className="bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-3 py-2 outline-none focus:border-blue-500 text-sm"
          >
            <option>GET</option>
            <option>POST</option>
            <option>PUT</option>
            <option>DELETE</option>
            <option>PATCH</option>
          </select>
          <input 
            type="text" 
            placeholder="https://api.example.com/data"
            value={activeRequest.url}
            onChange={(e) => setActiveRequest({...activeRequest, url: e.target.value})}
            className="flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-4 py-2 outline-none focus:border-blue-500 text-sm"
          />
          <button 
            onClick={handleSend}
            disabled={loading || !activeRequest.url}
            className="bg-blue-600 hover:bg-blue-700 px-6 py-2 rounded font-medium flex items-center gap-2 disabled:opacity-50 text-white text-sm"
          >
            {loading ? 'Sending...' : 'Send'}
            <Send size={16} />
          </button>
          <button 
            onClick={copyAsCurl}
            className="border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 p-2 rounded text-sm flex items-center gap-1"
            title="Copy as cURL"
          >
            <Terminal size={16} />
          </button>
          <button 
            onClick={saveRequest}
            className="border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 px-4 py-2 rounded text-sm"
          >
            Save
          </button>
        </div>

        {/* Request Details */}
        <div className="flex-1 flex overflow-hidden">
          <div className="w-1/2 p-4 border-r border-gray-200 dark:border-gray-700 flex flex-col gap-4 overflow-y-auto">
            <div className="flex gap-4">
              <div className="flex-1">
                <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase mb-2 block">Request Name</label>
                <input 
                  type="text"
                  value={activeRequest.name}
                  onChange={(e) => setActiveRequest({...activeRequest, name: e.target.value})}
                  className="w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-3 py-1 outline-none focus:border-blue-500 text-sm"
                />
              </div>
              <div className="w-40">
                <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase mb-2 block">Group</label>
                <select 
                  value={selectedGroupId}
                  onChange={(e) => setSelectedGroupId(e.target.value)}
                  className="w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-3 py-1 outline-none focus:border-blue-500 text-sm"
                >
                  {groups.map(g => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase mb-2 block">Headers</label>
              <div className="space-y-2 mb-2">
                {activeRequest.headers.map((h, i) => (
                  <div key={i} className="flex gap-2">
                    <input 
                      placeholder="Key"
                      value={h.key}
                      onChange={(e) => {
                        const newHeaders = [...activeRequest.headers];
                        newHeaders[i].key = e.target.value;
                        setActiveRequest({...activeRequest, headers: newHeaders});
                      }}
                      className="flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm"
                    />
                    <input 
                      placeholder="Value"
                      value={h.value}
                      onChange={(e) => {
                        const newHeaders = [...activeRequest.headers];
                        newHeaders[i].value = e.target.value;
                        setActiveRequest({...activeRequest, headers: newHeaders});
                      }}
                      className="flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm"
                    />
                    <button onClick={() => {
                      const newHeaders = activeRequest.headers.filter((_, idx) => idx !== i);
                      setActiveRequest({...activeRequest, headers: newHeaders});
                    }} className="text-gray-400 dark:text-gray-500 hover:text-red-500 dark:hover:text-red-400">
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <button 
                onClick={() => setActiveRequest({...activeRequest, headers: [...activeRequest.headers, {key: '', value: ''}]})}
                className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 flex items-center gap-1"
              >
                <Plus size={12} /> Add Header
              </button>
            </div>

            <div className="flex-1 flex flex-col min-h-[200px]">
              <div className="flex justify-between items-center mb-2">
                <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase">Body (JSON)</label>
                {jsonError ? (
                  <span className="text-[10px] text-red-500 dark:text-red-400 flex items-center gap-1">
                    <AlertCircle size={10} /> {jsonError}
                  </span>
                ) : activeRequest.body && (
                  <span className="text-[10px] text-green-600 dark:text-green-400 flex items-center gap-1">
                    <Check size={10} /> Valid JSON
                  </span>
                )}
              </div>
              <div className={`relative flex-1 w-full bg-gray-50 dark:bg-gray-800 border ${jsonError ? 'border-red-500' : 'border-gray-200 dark:border-gray-700'} rounded overflow-hidden`}>
                <pre 
                  ref={preRef}
                  className="absolute inset-0 p-3 font-mono text-sm pointer-events-none whitespace-pre overflow-hidden"
                  dangerouslySetInnerHTML={{ __html: highlightJson(activeRequest.body) + '\n' }}
                />
                <textarea 
                  value={activeRequest.body}
                  onChange={(e) => {
                    setActiveRequest({...activeRequest, body: e.target.value});
                    validateJson(e.target.value);
                  }}
                  onKeyDown={handleKeyDown}
                  onScroll={handleScroll}
                  className="absolute inset-0 w-full h-full p-3 font-mono text-sm bg-transparent border-none outline-none resize-none caret-gray-900 dark:caret-white text-transparent selection:bg-blue-200/50 dark:selection:bg-blue-900/50 whitespace-pre overflow-auto"
                  placeholder='{ "key": "value" }'
                  spellCheck={false}
                />
              </div>
              <button 
                onClick={() => {
                  try {
                    const formatted = JSON.stringify(JSON.parse(stripComments(activeRequest.body)), null, 2);
                    setActiveRequest({...activeRequest, body: formatted});
                    setJsonError(null);
                  } catch (e) {}
                }}
                className="mt-2 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white self-end bg-gray-100 dark:bg-gray-800 px-2 py-1 rounded"
              >
                Format JSON
              </button>
            </div>
          </div>

          <div className="w-1/2 p-4 flex flex-col overflow-hidden bg-gray-100 dark:bg-gray-950">
            <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase mb-2 block">Response</label>
            {response ? (
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="flex justify-between items-center mb-2">
                  <span className={`text-sm font-bold ${response.status < 400 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                    Status: {response.status} {response.statusText}
                  </span>
                  <button 
                    onClick={() => {
                      navigator.clipboard.writeText(JSON.stringify(response.data, null, 2));
                      alert('Response copied to clipboard!');
                    }}
                    className="text-xs text-gray-500 hover:text-blue-500 flex items-center gap-1 bg-gray-50 dark:bg-gray-800 px-2 py-1 rounded border border-gray-200 dark:border-gray-700"
                  >
                    <Copy size={12} /> Copy
                  </button>
                </div>
                <div className="flex-1 overflow-auto bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded p-3 font-mono text-sm">
                  <JsonView data={response.data} />
                </div>
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center text-gray-400 dark:text-gray-600 italic">
                {loading ? 'Sending request...' : 'Enter URL and click Send to see response'}
              </div>
            )}
          </div>
        </div>
      </div>

      <EnvironmentModal 
        isOpen={isEnvModalOpen} 
        onClose={() => setIsEnvModalOpen(false)}
        environments={environments}
        setEnvironments={setEnvironments}
      />
    </div>
  );
};

const EnvironmentModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  environments: Environment[];
  setEnvironments: (envs: Environment[]) => void;
}> = ({ isOpen, onClose, environments, setEnvironments }) => {
  const [selectedId, setSelectedId] = useState<string>(environments[0]?.id);
  const selectedEnv = environments.find(e => e.id === selectedId);
  const [isAddingEnv, setIsAddingEnv] = useState(false);
  const [newEnvName, setNewEnvName] = useState('');

  if (!isOpen) return null;

  const handleAddEnv = () => {
    if (newEnvName.trim()) {
      const newEnv = { id: Date.now().toString(), name: newEnvName.trim(), variables: [] };
      setEnvironments([...environments, newEnv]);
      setSelectedId(newEnv.id);
      setNewEnvName('');
      setIsAddingEnv(false);
    }
  };

  const deleteEnv = (id: string) => {
    if (id === 'no-env') return;
    if (confirm('Delete this environment?')) {
      const newEnvs = environments.filter(e => e.id !== id);
      setEnvironments(newEnvs);
      setSelectedId(newEnvs[0].id);
    }
  };

  const updateEnv = (updated: Environment) => {
    setEnvironments(environments.map(e => e.id === updated.id ? updated : e));
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-gray-900 w-full max-w-2xl rounded-lg shadow-xl flex flex-col max-h-[80vh]">
        <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex justify-between items-center">
          <h2 className="text-lg font-bold">Manage Environments</h2>
          <button onClick={onClose} className="text-gray-500 hover:text-red-500">
            <X size={20} />
          </button>
        </div>
        
        <div className="flex-1 flex overflow-hidden">
          <div className="w-1/3 border-r border-gray-200 dark:border-gray-700 p-4 overflow-y-auto">
            {isAddingEnv ? (
              <div className="mb-4 p-2 bg-gray-50 dark:bg-gray-800 rounded border border-blue-500">
                <input
                  autoFocus
                  placeholder="Env Name"
                  value={newEnvName}
                  onChange={(e) => setNewEnvName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddEnv();
                    if (e.key === 'Escape') setIsAddingEnv(false);
                  }}
                  className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm mb-2 outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button onClick={() => setIsAddingEnv(false)} className="text-[10px] text-gray-500">Cancel</button>
                  <button onClick={handleAddEnv} className="text-[10px] bg-blue-600 text-white px-2 py-0.5 rounded">Save</button>
                </div>
              </div>
            ) : (
              <button 
                onClick={() => {
                  setNewEnvName('');
                  setIsAddingEnv(true);
                }}
                className="w-full mb-4 flex items-center justify-center gap-2 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded text-sm font-medium"
              >
                <Plus size={16} /> New Environment
              </button>
            )}
            <div className="space-y-1">
              {environments.map(env => (
                <div 
                  key={env.id}
                  onClick={() => setSelectedId(env.id)}
                  className={`p-2 rounded cursor-pointer text-sm flex justify-between items-center ${selectedId === env.id ? 'bg-blue-600 text-white' : 'hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300'}`}
                >
                  <span className="truncate">{env.name}</span>
                  {env.id !== 'no-env' && (
                    <button onClick={(e) => { e.stopPropagation(); deleteEnv(env.id); }} className="text-gray-400 hover:text-red-400">
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
          
          <div className="flex-1 p-4 overflow-y-auto">
            {selectedEnv ? (
              <div>
                <div className="mb-4">
                  <label className="text-xs font-bold text-gray-500 uppercase mb-1 block">Name</label>
                  <input 
                    type="text"
                    value={selectedEnv.name}
                    onChange={(e) => updateEnv({ ...selectedEnv, name: e.target.value })}
                    className="w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-3 py-1 text-sm outline-none focus:border-blue-500"
                    disabled={selectedEnv.id === 'no-env'}
                  />
                </div>
                
                <label className="text-xs font-bold text-gray-500 uppercase mb-2 block">Variables</label>
                <div className="space-y-2 mb-4">
                  {selectedEnv.variables.map((v, i) => (
                    <div key={i} className="flex gap-2">
                      <input 
                        placeholder="Key"
                        value={v.key}
                        onChange={(e) => {
                          const newVars = [...selectedEnv.variables];
                          newVars[i].key = e.target.value;
                          updateEnv({ ...selectedEnv, variables: newVars });
                        }}
                        className="flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm outline-none"
                      />
                      <input 
                        placeholder="Value"
                        value={v.value}
                        onChange={(e) => {
                          const newVars = [...selectedEnv.variables];
                          newVars[i].value = e.target.value;
                          updateEnv({ ...selectedEnv, variables: newVars });
                        }}
                        className="flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm outline-none"
                      />
                      <button onClick={() => {
                        const newVars = selectedEnv.variables.filter((_, idx) => idx !== i);
                        updateEnv({ ...selectedEnv, variables: newVars });
                      }} className="text-gray-400 hover:text-red-500">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
                <button 
                  onClick={() => updateEnv({ ...selectedEnv, variables: [...selectedEnv.variables, { key: '', value: '' }] })}
                  className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-500 flex items-center gap-1"
                >
                  <Plus size={12} /> Add Variable
                </button>
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-gray-500 italic">
                Select an environment to manage variables
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const JsonView: React.FC<{ data: any }> = ({ data }) => {
  const formatJson = (obj: any) => {
    const json = JSON.stringify(obj, null, 2);
    if (!json) return '';

    return json.replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      (match) => {
        let cls = 'text-blue-600 dark:text-blue-400'; // number
        if (/^"/.test(match)) {
          if (/:$/.test(match)) {
            cls = 'text-purple-600 dark:text-purple-400 font-bold'; // key
          } else {
            cls = 'text-green-600 dark:text-green-400'; // string
          }
        } else if (/true|false/.test(match)) {
          cls = 'text-orange-600 dark:text-orange-400'; // boolean
        } else if (/null/.test(match)) {
          cls = 'text-gray-500 dark:text-gray-500'; // null
        }
        return `<span class="${cls}">${match}</span>`;
      }
    );
  };

  return (
    <pre 
      className="text-sm leading-relaxed break-words whitespace-pre-wrap"
      dangerouslySetInnerHTML={{ __html: formatJson(data) }}
    />
  );
};

export default App;
