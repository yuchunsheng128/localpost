import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow, PhysicalSize } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { Send, Plus, Folder, Trash2, Check, AlertCircle, FolderPlus, Sun, Moon, Upload, Settings, X, Globe, Copy, Terminal, ChevronRight, ChevronDown, Clock, Download } from 'lucide-react';

interface ApiParameter {
  name: string;
  type: string; // swagger type: string, integer, object, etc.
  mappedType: number; // custom format type: 1, 2, 3, 7
  description: string;
  required: boolean;
  isArray: boolean;
  ref?: string;
  example?: any;
  properties?: ApiParameter[];
}

interface ApiRoute {
  region: string;
  backendType: string;
  backendValue: string;
  path: string;
}

interface ApiRequest {
  id: string;
  name: string;
  method: string;
  url: string;
  headers: { key: string; value: string; enabled?: boolean }[];
  body: string;
  service?: string;
  grpcMethod?: string;
  proto?: string;
  protoPath?: string;
  description?: string;
  version?: string;
  action?: string;
  requestParameters?: ApiParameter[];
  responseParameters?: ApiParameter[];
  groupName?: string;
  routes?: ApiRoute[];
}

interface GrpcChunk {
  id: string;
  data: any;
  timestamp: string;
}

interface ApiGroup {
  id: string;
  name: string;
  requests: ApiRequest[];
  groups?: ApiGroup[];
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

const STANDARD_HEADERS = [
  'Accept', 'Accept-Charset', 'Accept-Encoding', 'Accept-Language', 'Accept-Ranges', 'Age', 'Allow', 'Authorization',
  'Cache-Control', 'Connection', 'Content-Encoding', 'Content-Language', 'Content-Length', 'Content-Location', 'Content-MD5',
  'Content-Range', 'Content-Type', 'Cookie', 'Date', 'ETag', 'Expect', 'Expires', 'From', 'Host', 'If-Match',
  'If-Modified-Since', 'If-None-Match', 'If-Range', 'If-Unmodified-Since', 'Last-Modified', 'Location', 'Max-Forwards',
  'Pragma', 'Proxy-Authenticate', 'Proxy-Authorization', 'Range', 'Referer', 'Retry-After', 'Server', 'TE', 'Trailer',
  'Transfer-Encoding', 'Upgrade', 'User-Agent', 'Vary', 'Via', 'Warning', 'WWW-Authenticate', 'X-Request-ID',
  'X-Forwarded-For', 'X-Forwarded-Proto', 'X-Forwarded-Host'
];

// Global fallback for drag and drop since dataTransfer can be flaky in some webview versions
let draggedRequestId: string | null = null;

const App: React.FC = () => {
  const [groups, setGroups] = useState<ApiGroup[]>(() => {
    const saved = localStorage.getItem('api-groups');
    return saved ? JSON.parse(saved) : [{ id: 'default', name: 'My Collection', requests: [] }];
  });

  const [activeTabId, setActiveTabId] = useState<string | null>(() => {
    return localStorage.getItem('active-tab-id');
  });

  const [tabs, setTabs] = useState<ApiRequest[]>(() => {
    const saved = localStorage.getItem('open-tabs');
    return saved ? JSON.parse(saved) : [];
  });

  const [selectedGroupId, setSelectedGroupId] = useState<string>(() => {
    return localStorage.getItem('last-selected-group-id') || (groups[0]?.id || 'default');
  });

  const [activeRequest, setActiveRequest] = useState<ApiRequest>(() => {
    const lastId = localStorage.getItem('active-tab-id');
    const savedTabs = localStorage.getItem('open-tabs');
    if (lastId && savedTabs) {
      const parsedTabs: ApiRequest[] = JSON.parse(savedTabs);
      const found = parsedTabs.find(t => t.id === lastId);
      if (found) return found;
    }
    
    const lastReqId = localStorage.getItem('last-active-request-id');
    if (lastReqId) {
      const findRequest = (items: ApiGroup[]): ApiRequest | null => {
        for (const g of items) {
          const found = g.requests.find(r => r.id === lastReqId);
          if (found) return found;
          if (g.groups) {
            const subFound = findRequest(g.groups);
            if (subFound) return subFound;
          }
        }
        return null;
      };
      const found = findRequest(groups);
      if (found) return found;
    }
    return {
      id: Date.now().toString(),
      name: 'New Request',
      method: 'GET',
      url: '',
      headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
      body: '',
    };
  });

  const [responses, setResponses] = useState<Record<string, any>>({});
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set());
  const [jsonError, setJsonError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const protoFileInputRef = useRef<HTMLInputElement>(null);
  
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
  const [parentGroupId, setParentGroupId] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => {
    const saved = localStorage.getItem('expanded-groups');
    return saved ? new Set(JSON.parse(saved)) : new Set(['default']);
  });
  const [deleteConfirm, setDeleteConfirm] = useState<{ type: 'group' | 'env', id: string, name?: string } | null>(null);
  const [parsedServices, setParsedServices] = useState<{name: string, methods: string[]}[]>([]);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('theme');
    return (saved as 'light' | 'dark') || 'dark';
  });

  const [autocomplete, setAutocomplete] = useState<{
    visible: boolean;
    x: number;
    y: number;
    filter: string;
    target: 'url' | 'body' | { type: 'header', index: number, field: 'key' | 'value' };
    index: number;
  }>({ visible: false, x: 0, y: 0, filter: '', target: 'url', index: 0 });

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = localStorage.getItem('sidebar-width');
    return saved ? parseInt(saved, 10) : 260;
  });
  const [isResizing, setIsResizing] = useState(false);
  const [isHeadersExpanded, setIsHeadersExpanded] = useState(() => {
    return localStorage.getItem('is-headers-expanded') !== 'false';
  });
  const [isHeadersBulkMode, setIsHeadersBulkMode] = useState(false);
  const [headersBulkText, setHeadersBulkText] = useState('');
  const [selectedHeaderIndices, setSelectedHeaderIndices] = useState<Set<number>>(new Set());
  const [lastSelectedHeaderIndex, setLastSelectedHeaderIndex] = useState<number | null>(null);
  const [isBodyExpanded, setIsBodyExpanded] = useState(() => {
    return localStorage.getItem('is-body-expanded') !== 'false';
  });
  const [isResponseExpanded, setIsResponseExpanded] = useState(() => {
    return localStorage.getItem('is-response-expanded') !== 'false';
  });
  const [isRouteExpanded, setIsRouteExpanded] = useState(false);
  const [isImportMenuOpen, setIsImportMenuOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [selectedExportRequestIds, setSelectedExportRequestIds] = useState<Set<string>>(new Set());
  const [serviceCode, setServiceCode] = useState(() => {
    return localStorage.getItem('service-code') || '';
  });
  const [selectedImportType, setSelectedImportType] = useState<'postman' | 'swagger' | null>(null);
  const [recentSwaggerPaths, setRecentSwaggerPaths] = useState<string[]>(() => {
    const saved = localStorage.getItem('recent-swagger-paths');
    return saved ? JSON.parse(saved) : [];
  });

  useEffect(() => {
    localStorage.setItem('active-tab-id', activeTabId || '');
    localStorage.setItem('open-tabs', JSON.stringify(tabs));
  }, [activeTabId, tabs]);

  const findGroupIdByRequestId = (requestId: string, items: ApiGroup[]): string | null => {
    for (const group of items) {
      if (group.requests.find(r => r.id === requestId)) return group.id;
      if (group.groups) {
        const foundId = findGroupIdByRequestId(requestId, group.groups);
        if (foundId) return foundId;
      }
    }
    return null;
  };

  const openTab = (req: ApiRequest) => {
    setTabs(prev => {
      if (prev.find(t => t.id === req.id)) return prev;
      return [...prev, req];
    });
    setActiveTabId(req.id);
    setActiveRequest(req);
    
    const gid = findGroupIdByRequestId(req.id, groups);
    if (gid) setSelectedGroupId(gid);
  };

  const closeTab = (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const newTabs = tabs.filter(t => t.id !== id);
    setTabs(newTabs);
    
    if (activeTabId === id) {
      if (newTabs.length > 0) {
        const nextTab = newTabs[newTabs.length - 1];
        setActiveTabId(nextTab.id);
        setActiveRequest(nextTab);
      } else {
        setActiveTabId(null);
        const newReq = {
          id: Date.now().toString(),
          name: 'New Request',
          method: 'GET',
          url: '',
          headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
          body: '',
        };
        setActiveRequest(newReq);
      }
    }
  };

  const duplicateTab = (tab: ApiRequest, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const newId = Date.now().toString() + Math.random().toString(36).substr(2, 5);
    const newTab: ApiRequest = {
      ...tab,
      id: newId,
      name: `${tab.name} (Copy)`
    };
    setTabs(prev => {
      // Find current tab index to insert after
      const currentIdx = prev.findIndex(t => t.id === tab.id);
      const nextTabs = [...prev];
      if (currentIdx !== -1) {
        nextTabs.splice(currentIdx + 1, 0, newTab);
      } else {
        nextTabs.push(newTab);
      }
      return nextTabs;
    });
    setActiveTabId(newId);
    setActiveRequest(newTab);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'w') {
        if (activeTabId) {
          e.preventDefault();
          closeTab(activeTabId);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTabId, tabs]); // tabs added to ensure closeTab logic uses latest tabs if it were to

  useEffect(() => {
    localStorage.setItem('last-active-request-id', activeRequest.id);
    localStorage.setItem('last-selected-group-id', selectedGroupId);
    
    // Sync activeRequest changes back to the active tab in tabs list
    if (activeTabId === activeRequest.id) {
      setTabs(prev => prev.map(t => t.id === activeRequest.id ? { ...activeRequest } : t));
    }
  }, [activeRequest, selectedGroupId, activeTabId]);

  useEffect(() => {
    // Restore and track window size
    const handleWindowState = async () => {
      // @ts-ignore
      if (window.__TAURI_INTERNALS__) {
        const win = getCurrentWindow();
        const savedSize = localStorage.getItem('window-size');
        if (savedSize) {
          try {
            const { width, height } = JSON.parse(savedSize);
            await win.setSize(new PhysicalSize(width, height));
          } catch (e) {
            console.error('Failed to restore window size:', e);
          }
        }

        // Use a debounce or simple interval to save size to avoid too many writes
        const saveSize = async () => {
          try {
            const size = await win.innerSize();
            localStorage.setItem('window-size', JSON.stringify({ width: size.width, height: size.height }));
          } catch (e) {
            console.error('Failed to save window size:', e);
          }
        };

        const unlisten = await win.onResized(() => {
          saveSize();
        });
        
        return unlisten;
      }
    };

    const unlistenPromise = handleWindowState();
    return () => {
      unlistenPromise.then(unlisten => unlisten?.());
    };
  }, []);

  useEffect(() => {
    localStorage.setItem('recent-swagger-paths', JSON.stringify(recentSwaggerPaths));
  }, [recentSwaggerPaths]);

  useEffect(() => {
    localStorage.setItem('service-code', serviceCode);
  }, [serviceCode]);

  useEffect(() => {
    localStorage.setItem('sidebar-width', sidebarWidth.toString());
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem('is-headers-expanded', isHeadersExpanded.toString());
  }, [isHeadersExpanded]);

  useEffect(() => {
    localStorage.setItem('is-body-expanded', isBodyExpanded.toString());
  }, [isBodyExpanded]);

  useEffect(() => {
    localStorage.setItem('is-response-expanded', isResponseExpanded.toString());
  }, [isResponseExpanded]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (isResizing) {
        const newWidth = e.clientX;
        if (newWidth > 150 && newWidth < 600) {
          setSidebarWidth(newWidth);
        }
      }
    };
    const handleMouseUp = () => setIsResizing(false);

    if (isResizing) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing]);

  useEffect(() => {
    localStorage.setItem('theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
      document.documentElement.style.colorScheme = 'dark';
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.style.colorScheme = 'light';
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

  useEffect(() => {
    // @ts-ignore
    if (window.__TAURI_INTERNALS__ && activeRequest.method === 'gRPC' && activeRequest.protoPath) {
      invoke('parse_proto', { 
        req: {
          proto: activeRequest.proto || '', 
          protoPath: activeRequest.protoPath
        }
      })
        .then(res => setParsedServices(res as any))
        .catch(err => console.error('Parse error:', err));
    } else {
      setParsedServices([]);
    }
  }, [activeRequest.protoPath, activeRequest.method]);

  useEffect(() => {
    localStorage.setItem('expanded-groups', JSON.stringify(Array.from(expandedGroups)));
  }, [expandedGroups]);

  useEffect(() => {
    if (isHeadersBulkMode) {
      setHeadersBulkText(headersToString(activeRequest.headers));
    }
  }, [activeRequest.id, isHeadersBulkMode]);

  useEffect(() => {
    // Auto-save activeRequest to groups
    const timer = setTimeout(() => {
      if (!activeRequest.id || !selectedGroupId) return;
      
      setGroups(prevGroups => {
        const updateRecursively = (items: ApiGroup[]): ApiGroup[] => {
          return items.map(group => {
            if (group.id === selectedGroupId) {
              const reqIndex = group.requests.findIndex(r => r.id === activeRequest.id);
              if (reqIndex !== -1) {
                // Check if actually different to avoid unnecessary state updates
                const current = group.requests[reqIndex];
                const changed = 
                  current.name !== activeRequest.name ||
                  current.method !== activeRequest.method ||
                  current.url !== activeRequest.url ||
                  current.body !== activeRequest.body ||
                  current.service !== activeRequest.service ||
                  current.grpcMethod !== activeRequest.grpcMethod ||
                  current.proto !== activeRequest.proto ||
                  current.protoPath !== activeRequest.protoPath ||
                  JSON.stringify(current.headers) !== JSON.stringify(activeRequest.headers);
                
                if (changed) {
                  const updatedRequests = [...group.requests];
                  updatedRequests[reqIndex] = { ...activeRequest };
                  return { ...group, requests: updatedRequests };
                }
              }
            }
            if (group.groups) {
              const updatedSubGroups = updateRecursively(group.groups);
              if (updatedSubGroups !== group.groups) {
                return { ...group, groups: updatedSubGroups };
              }
            }
            return group;
          });
        };
        return updateRecursively(prevGroups);
      });
    }, 500); // 500ms debounce

    return () => clearTimeout(timer);
  }, [activeRequest, selectedGroupId]);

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
    // Preserve strings but remove single-line and multi-line comments
    return str.replace(/("(?:\\.|[^\\"])*")|\/\/.*|\/\*[\s\S]*?\*\//g, (_m, g1) => g1 ? g1 : "");
  };

  const headersToString = (headers: { key: string; value: string; enabled?: boolean }[]) => {
    return headers
      .filter(h => h.key || h.value)
      .map(h => `${h.enabled === false ? '// ' : ''}${h.key}: ${h.value}`)
      .join('\n');
  };

  const stringToHeaders = (text: string) => {
    const lines = text.split('\n').filter(line => line.trim());
    if (lines.length === 0) return [{ key: '', value: '', enabled: true }];
    
    return lines.map(line => {
      let enabled = true;
      let cleaned = line.trim();
      if (cleaned.startsWith('//')) {
        enabled = false;
        cleaned = cleaned.substring(2).trim();
      }
      const firstColon = cleaned.indexOf(':');
      if (firstColon === -1) return { key: cleaned, value: '', enabled };
      return {
        key: cleaned.substring(0, firstColon).trim(),
        value: cleaned.substring(firstColon + 1).trim(),
        enabled
      };
    });
  };

  const handleHeaderRowClick = (e: React.MouseEvent, index: number) => {
    const next = new Set(selectedHeaderIndices);
    
    if (e.shiftKey && lastSelectedHeaderIndex !== null) {
      const start = Math.min(lastSelectedHeaderIndex, index);
      const end = Math.max(lastSelectedHeaderIndex, index);
      for (let i = start; i <= end; i++) {
        next.add(i);
      }
    } else if (e.metaKey || e.ctrlKey) {
      if (next.has(index)) next.delete(index);
      else next.add(index);
      setLastSelectedHeaderIndex(index);
    } else {
      next.clear();
      next.add(index);
      setLastSelectedHeaderIndex(index);
    }
    
    setSelectedHeaderIndices(next);
  };

  const handleHeaderPaste = (e: React.ClipboardEvent, index: number, _field: 'key' | 'value') => {
    const text = e.clipboardData.getData('text/plain');
    if (text.includes('\n')) {
      e.preventDefault();
      const newHeadersFromText = stringToHeaders(text);
      const currentHeaders = [...activeRequest.headers];
      
      // 粘贴的位置在聚焦的位置下面
      currentHeaders.splice(index + 1, 0, ...newHeadersFromText);
      
      setActiveRequest({ ...activeRequest, headers: currentHeaders });
    }
  };

  const handleGlobalHeadersCopy = (e: ClipboardEvent) => {
    // Only intercept if we have selections and the focus is not in an input that has its own selection
    const activeEl = document.activeElement;
    const isInput = activeEl?.tagName === 'INPUT' || activeEl?.tagName === 'TEXTAREA';
    
    if (selectedHeaderIndices.size > 0) {
      // If we are in an input but no text is selected, or if we clicked the row gutter
      const selection = window.getSelection()?.toString();
      if (!selection || !isInput) {
        e.preventDefault();
        const selectedHeaders = Array.from(selectedHeaderIndices)
          .sort((a, b) => a - b)
          .map(i => activeRequest.headers[i])
          .filter(Boolean);
        
        if (selectedHeaders.length > 0) {
          const text = headersToString(selectedHeaders);
          e.clipboardData?.setData('text/plain', text);
        }
      }
    }
  };

  useEffect(() => {
    window.addEventListener('copy', handleGlobalHeadersCopy);
    return () => {
      window.removeEventListener('copy', handleGlobalHeadersCopy);
    };
  }, [selectedHeaderIndices, activeRequest.headers]);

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

  const handleCancel = async (id?: string) => {
    const requestId = id || activeRequest.id;
    console.log('Attempting to cancel request:', requestId);
    if (!loadingIds.has(requestId)) return;
    // @ts-ignore
    if (window.__TAURI_INTERNALS__) {
      try {
        await invoke('cancel_request', { id: requestId });
        console.log('Cancel command invoked for:', requestId);
      } catch (err) {
        console.error('Cancel error:', err);
      }
    }
  };

  const handleSend = async () => {
    if (activeRequest.body && !validateJson(activeRequest.body)) return;
    
    const requestId = activeRequest.id;
    console.log(`[handleSend] Starting request ${requestId} to ${activeRequest.url}`);
    const startTime = performance.now();
    
    // Use stable way to update Set state
    setLoadingIds(prev => new Set([...Array.from(prev), requestId]));
    setResponses(prev => ({ ...prev, [requestId]: null }));
    
    try {
      let resolvedUrl = resolveVariables(activeRequest.url);
      const resolvedBody = resolveVariables(stripComments(activeRequest.body));
      
      // Auto-add protocol if missing (defaults to http://)
      if (resolvedUrl && !resolvedUrl.startsWith('http://') && !resolvedUrl.startsWith('https://')) {
        resolvedUrl = 'http://' + resolvedUrl;
      }

      // Special handling and hints for gRPC or localhost
      if (resolvedUrl.includes('localhost')) {
        if (activeRequest.method === 'gRPC') {
          console.warn('gRPC: Using localhost on macOS might cause connection reset. Consider using 127.0.0.1');
        }
      }

      const headersObj = activeRequest.headers.reduce((acc, curr) => {
        if (curr.key && curr.enabled !== false) {
          acc[resolveVariables(curr.key)] = resolveVariables(curr.value);
        }
        return acc;
      }, {} as any);

      let responseData: any;
      // @ts-ignore
      if (window.__TAURI_INTERNALS__) {
        if (activeRequest.method === 'gRPC') {
          console.log(`[handleSend] Invoking grpc_request for ${requestId}`);
          try {
            const res = await invoke('grpc_request', {
              req: {
                id: requestId,
                url: resolvedUrl,
                service: activeRequest.service || '',
                method: activeRequest.grpcMethod || '',
                proto: activeRequest.proto || '',
                protoPath: activeRequest.protoPath || '',
                data: resolvedBody ? JSON.parse(resolvedBody) : {},
              }
            });
            console.log(`[handleSend] gRPC request succeeded for ${requestId}`);
            
            responseData = {
              status: 200,
              statusText: 'OK (gRPC)',
              headers: {},
              data: res, // Now always an array of GrpcChunk from backend
              isStreaming: true, // Treat as streaming to show chunks with timestamps
              duration: performance.now() - startTime
            };
          } catch (invokeErr: any) {
            console.error(`[handleSend] gRPC Invoke Error for ${requestId}:`, invokeErr);
            throw invokeErr;
          }
        } else {
          console.log(`[handleSend] Invoking proxy_request for ${requestId}`);
          responseData = await invoke('proxy_request', {
            req: {
              id: requestId,
              method: activeRequest.method,
              url: resolvedUrl,
              headers: headersObj,
              data: resolvedBody ? JSON.parse(resolvedBody) : null,
            }
          });
          responseData.duration = performance.now() - startTime;
        }
      } else {
        const res = await axios.post('http://localhost:3001/api/proxy', {
          method: activeRequest.method,
          url: resolvedUrl,
          headers: headersObj,
          data: resolvedBody ? JSON.parse(resolvedBody) : undefined,
        });
        responseData = res.data;
        responseData.duration = performance.now() - startTime;
      }
      
      console.log(`[handleSend] Setting response for ${requestId}`);
      setResponses(prev => ({ ...prev, [requestId]: responseData }));
    } catch (err: any) {
      console.error(`[handleSend] Request failed for ${requestId}:`, err);
      const endTime = performance.now();
      
      let errorMsg = 'Unknown error occurred';
      if (typeof err === 'string') {
        errorMsg = err;
      } else if (err && err.message) {
        errorMsg = err.message;
      } else {
        try {
          errorMsg = JSON.stringify(err);
          if (errorMsg === '{}' && err) errorMsg = String(err);
        } catch {
          errorMsg = String(err);
        }
      }

      setResponses(prev => ({ 
        ...prev, 
        [requestId]: { 
          status: 500,
          statusText: 'Request Error',
          data: errorMsg,
          duration: endTime - startTime
        }
      }));
    } finally {
      console.log(`[handleSend] Cleaning up loading state for ${requestId}`);
      // Force remove from loading state
      setLoadingIds(prev => {
        const next = new Set(prev);
        next.delete(requestId);
        return next;
      });
    }
  };

  const saveRequest = () => {
    const updateGroupsRecursively = (items: ApiGroup[]): ApiGroup[] => {
      return items.map(group => {
        let updatedRequests = group.requests.filter(r => r.id !== activeRequest.id);
        if (group.id === selectedGroupId) {
          updatedRequests.push({ ...activeRequest });
        }
        return {
          ...group,
          requests: updatedRequests,
          groups: group.groups ? updateGroupsRecursively(group.groups) : undefined
        };
      });
    };

    setGroups(updateGroupsRecursively(groups));
  };

  const addGroup = (parentId: string | null = null) => {
    setNewGroupName('');
    setParentGroupId(parentId);
    setIsAddingGroup(true);
  };

  const addRequest = (groupId: string) => {
    const newReq: ApiRequest = {
      id: Date.now().toString(),
      name: 'New Request',
      method: 'GET',
      url: '',
      headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
      body: '',
    };

    const updateRecursively = (items: ApiGroup[]): ApiGroup[] => {
      return items.map(group => {
        if (group.id === groupId) {
          return {
            ...group,
            requests: [...group.requests, newReq]
          };
        }
        if (group.groups) {
          return {
            ...group,
            groups: updateRecursively(group.groups)
          };
        }
        return group;
      });
    };

    setGroups(updateRecursively(groups));
    setActiveRequest(newReq);
    setSelectedGroupId(groupId);
    setExpandedGroups(prev => new Set(prev).add(groupId));
  };

  const handleAddGroup = () => {
    if (newGroupName.trim()) {
      const newGroup: ApiGroup = { id: Date.now().toString(), name: newGroupName.trim(), requests: [] };
      
      if (parentGroupId) {
        const updateGroupsRecursively = (items: ApiGroup[]): ApiGroup[] => {
          return items.map(group => {
            if (group.id === parentGroupId) {
              return {
                ...group,
                groups: [...(group.groups || []), newGroup]
              };
            }
            if (group.groups) {
              return {
                ...group,
                groups: updateGroupsRecursively(group.groups)
              };
            }
            return group;
          });
        };
        setGroups(updateGroupsRecursively(groups));
        setExpandedGroups(prev => new Set(prev).add(parentGroupId));
      } else {
        setGroups([...groups, newGroup]);
      }
      
      setSelectedGroupId(newGroup.id);
      setNewGroupName('');
      setIsAddingGroup(false);
      setParentGroupId(null);
    }
  };

  const deleteGroup = (id: string) => {
    setDeleteConfirm({ type: 'group', id });
  };

  const handleConfirmDelete = () => {
    if (!deleteConfirm) return;

    if (deleteConfirm.type === 'group') {
      const deleteRecursively = (items: ApiGroup[]): ApiGroup[] => {
        return items
          .filter(group => group.id !== deleteConfirm.id)
          .map(group => ({
            ...group,
            groups: group.groups ? deleteRecursively(group.groups) : undefined
          }));
      };
      setGroups(deleteRecursively(groups));
    } else if (deleteConfirm.type === 'env') {
      if (deleteConfirm.id === 'no-env') return;
      const newEnvs = environments.filter(e => e.id !== deleteConfirm.id);
      setEnvironments(newEnvs);
      setActiveEnvId(newEnvs[0].id);
    }
    setDeleteConfirm(null);
  };

  const toggleGroup = (id: string) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const getCaretCoordinates = (element: HTMLTextAreaElement | HTMLInputElement, position: number) => {
    const div = document.createElement('div');
    const style = window.getComputedStyle(element);
    const properties = [
      'direction', 'boxSizing', 'width', 'height', 'overflowX', 'overflowY',
      'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
      'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'fontSizeAdjust', 'lineHeight', 'fontFamily',
      'textAlign', 'textTransform', 'textIndent', 'textDecoration', 'letterSpacing', 'wordSpacing', 'tabSize', 'MozTabSize'
    ];

    div.style.position = 'absolute';
    div.style.visibility = 'hidden';
    div.style.whiteSpace = 'pre-wrap';
    div.style.wordWrap = 'break-word';

    properties.forEach(prop => {
      // @ts-ignore
      div.style[prop] = style[prop];
    });

    div.textContent = element.value.substring(0, position);
    
    if (element.nodeName === 'INPUT') div.style.whiteSpace = 'pre';

    const span = document.createElement('span');
    span.textContent = element.value.substring(position) || '.';
    div.appendChild(span);

    document.body.appendChild(div);
    const { offsetLeft: left, offsetTop: top } = span;
    const rect = element.getBoundingClientRect();
    document.body.removeChild(div);

    return {
      top: rect.top + top - element.scrollTop,
      left: rect.left + left - element.scrollLeft
    };
  };

  const checkAutocomplete = (text: string, cursor: number, target: 'url' | 'body' | { type: 'header', index: number, field: 'key' | 'value' }) => {
    const before = text.substring(0, cursor);
    const variableMatch = before.match(/\{\{([^{}]*)$/);
    
    const activeEl = document.activeElement as HTMLTextAreaElement | HTMLInputElement;
    const coords = activeEl ? getCaretCoordinates(activeEl, cursor) : { top: 0, left: 0 };

    if (variableMatch) {
      setAutocomplete(prev => ({
        ...prev,
        visible: true,
        filter: variableMatch[1],
        target,
        index: 0,
        x: coords.left,
        y: coords.top + 20
      }));
    } else if (typeof target === 'object' && target.type === 'header' && target.field === 'key' && text.length > 0) {
      setAutocomplete(prev => ({
        ...prev,
        visible: true,
        filter: text,
        target,
        index: 0,
        x: coords.left,
        y: coords.top + 20
      }));
    } else {
      setAutocomplete(prev => ({ ...prev, visible: false }));
    }
  };

  const getSuggestions = () => {
    const activeEnv = environments.find(e => e.id === activeEnvId);
    const before = (document.activeElement as HTMLInputElement | HTMLTextAreaElement)?.value.substring(0, (document.activeElement as HTMLInputElement | HTMLTextAreaElement)?.selectionStart || 0) || '';
    const isInsideVariable = /\{\{[^{}]*$/.test(before);

    if (isInsideVariable) {
      if (!activeEnv) return [];
      return activeEnv.variables
        .filter(v => v.key && v.key.toLowerCase().includes(autocomplete.filter.toLowerCase()))
        .map(v => v.key);
    } else if (typeof autocomplete.target === 'object' && autocomplete.target.type === 'header' && autocomplete.target.field === 'key') {
      return STANDARD_HEADERS
        .filter(h => h.toLowerCase().includes(autocomplete.filter.toLowerCase()))
        .slice(0, 10);
    }
    
    return [];
  };

  const applySuggestion = (suggestion: string) => {
    const target = autocomplete.target;
    const before = (document.activeElement as HTMLInputElement | HTMLTextAreaElement)?.value.substring(0, (document.activeElement as HTMLInputElement | HTMLTextAreaElement)?.selectionStart || 0) || '';
    const isInsideVariable = /\{\{[^{}]*$/.test(before);

    if (isInsideVariable) {
      const insertText = suggestion + '}}';
      const updateText = (current: string, cursor: number) => {
        const b = current.substring(0, cursor);
        const a = current.substring(cursor);
        const lastBraces = b.lastIndexOf('{{');
        if (lastBraces === -1) return current;
        return current.substring(0, lastBraces) + '{{' + insertText + a;
      };

      if (target === 'url') {
        const input = document.querySelector('input[placeholder="https://api.example.com/data"]') as HTMLInputElement;
        const cursor = input?.selectionStart || 0;
        setActiveRequest(prev => ({ ...prev, url: updateText(prev.url, cursor) }));
        setTimeout(() => input?.focus(), 0);
      } else if (target === 'body') {
        const textarea = document.querySelector('textarea[spellcheck="false"]') as HTMLTextAreaElement;
        const cursor = textarea?.selectionStart || 0;
        setActiveRequest(prev => ({ ...prev, body: updateText(prev.body, cursor) }));
        setTimeout(() => textarea?.focus(), 0);
      } else if (typeof target === 'object' && target.type === 'header') {
        const newHeaders = [...activeRequest.headers];
        const h = newHeaders[target.index];
        const field = target.field;
        const text = h[field] || '';
        const lastBraces = text.lastIndexOf('{{');
        if (lastBraces !== -1) {
          newHeaders[target.index] = { ...h, [field]: text.substring(0, lastBraces) + '{{' + insertText };
          setActiveRequest(prev => ({ ...prev, headers: newHeaders }));
        }
      }
    } else if (typeof target === 'object' && target.type === 'header' && target.field === 'key') {
      const newHeaders = [...activeRequest.headers];
      newHeaders[target.index] = { ...newHeaders[target.index], key: suggestion };
      setActiveRequest(prev => ({ ...prev, headers: newHeaders }));
    }
    
    setAutocomplete(prev => ({ ...prev, visible: false }));
  };

  const duplicateRequest = (groupId: string, request: ApiRequest) => {
    const newRequest = {
      ...request,
      id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
      name: `${request.name} (Copy)`
    };

    const updateRecursively = (items: ApiGroup[]): ApiGroup[] => {
      return items.map(group => {
        if (group.id === groupId) {
          return {
            ...group,
            requests: [...group.requests, newRequest]
          };
        }
        if (group.groups) {
          return {
            ...group,
            groups: updateRecursively(group.groups)
          };
        }
        return group;
      });
    };

    setGroups(updateRecursively(groups));
    setActiveRequest(newRequest);
    setSelectedGroupId(groupId);
  };

  const moveRequest = (requestId: string, targetGroupId: string, targetIndex?: number) => {
    console.log(`[moveRequest] Moving ${requestId} to group ${targetGroupId} at index ${targetIndex}`);
    let movedRequest: ApiRequest | null = null;
    let originalGroupId: string | null = null;
    let originalIndex: number | null = null;

    // 1. Find and remove the request from its current location
    const findAndRemove = (items: ApiGroup[]): ApiGroup[] => {
      return items.map(group => {
        const idx = group.requests.findIndex(r => r.id === requestId);
        if (idx !== -1) {
          movedRequest = { ...group.requests[idx] };
          originalGroupId = group.id;
          originalIndex = idx;
          const updatedRequests = group.requests.filter(r => r.id !== requestId);
          return { ...group, requests: updatedRequests };
        }
        if (group.groups) {
          return { ...group, groups: findAndRemove(group.groups) };
        }
        return group;
      });
    };

    const nextGroups = findAndRemove(groups);
    if (!movedRequest) return;

    // 2. Adjust targetIndex if moving within the same group
    let finalTargetIndex = targetIndex;
    if (originalGroupId === targetGroupId && originalIndex !== null && finalTargetIndex !== undefined) {
      if (originalIndex < finalTargetIndex) {
        finalTargetIndex--;
      }
    }

    // 3. Insert into the target group
    const insertIntoTarget = (items: ApiGroup[]): ApiGroup[] => {
      return items.map(group => {
        if (group.id === targetGroupId) {
          const newRequests = [...group.requests];
          const idx = finalTargetIndex === undefined ? newRequests.length : Math.max(0, Math.min(finalTargetIndex, newRequests.length));
          newRequests.splice(idx, 0, movedRequest!);
          return { ...group, requests: newRequests };
        }
        if (group.groups) {
          return { ...group, groups: insertIntoTarget(group.groups) };
        }
        return group;
      });
    };

    setGroups(insertIntoTarget(nextGroups));
    setSelectedGroupId(targetGroupId);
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

  const copyAsGrpcurl = () => {
    const resolvedUrl = resolveVariables(activeRequest.url);
    const resolvedBody = resolveVariables(stripComments(activeRequest.body));
    const addr = resolvedUrl.replace(/^https?:\/\//, '');
    const isPlaintext = !resolvedUrl.startsWith('https://');
    
    let cmd = `grpcurl `;
    if (isPlaintext) cmd += `-plaintext `;
    
    if (activeRequest.protoPath) {
      const pathParts = activeRequest.protoPath.split('/');
      const fileName = pathParts.pop();
      const parentDir = pathParts.join('/') || '.';
      cmd += `-import-path "${parentDir}" -proto "${fileName}" `;
    }
    
    if (resolvedBody) {
      const escapedBody = resolvedBody.replace(/'/g, "'\\''");
      cmd += `-d '${escapedBody}' `;
    }
    
    cmd += `"${addr}" "${activeRequest.service}/${activeRequest.grpcMethod}"`;
    
    navigator.clipboard.writeText(cmd);
    alert('grpcurl command copied to clipboard!');
  };

  const processSwaggerContent = (content: any, filePath?: string) => {
    const paths = content.paths || {};
    const groupMap: Record<string, ApiRequest[]> = {};
    const ungroupedRequests: ApiRequest[] = [];
    
    const definitions = content.definitions || content.components?.schemas || {};
    const globalVersion = content.info?.version || '2025-01-01';
    let detectedVersion: string | null = null;

    const mapIdlType = (type: string, format?: string): number => {
      if (type === 'string') return 1;
      if (type === 'integer') return format === 'int64' ? 3 : 2;
      if (type === 'boolean') return 5;
      if (type === 'number') return 2;
      if (type === 'object' || !type) return 7;
      return 1;
    };

    const resolveSchema = (schema: any): any => {
      if (!schema) return null;
      if (schema.$ref) {
        const refPath = schema.$ref.split('/');
        const refName = refPath[refPath.length - 1];
        return { ...definitions[refName], _refName: refName };
      }
      return schema;
    };

    const parseParameters = (schema: any, depth = 0): ApiParameter[] => {
      if (depth > 3) return [];
      const resolved = resolveSchema(schema);
      if (!resolved) return [];

      const props = resolved.properties || {};
      return Object.entries(props).map(([key, propSchema]: [string, any]) => {
        const pResolved = resolveSchema(propSchema);
        return {
          name: key,
          type: pResolved?.type || 'object',
          mappedType: mapIdlType(pResolved?.type, pResolved?.format),
          description: pResolved?.description || '',
          required: resolved.required?.includes(key) || false,
          isArray: pResolved?.type === 'array',
          ref: propSchema.$ref ? propSchema.$ref.split('/').pop() : (pResolved?.items?.$ref ? pResolved.items.$ref.split('/').pop() : ''),
          example: pResolved?.example || '',
          properties: pResolved?.type === 'object' ? parseParameters(pResolved, depth + 1) : (pResolved?.type === 'array' ? parseParameters(pResolved.items, depth + 1) : [])
        };
      });
    };

    const generateExampleFromSchema = (schema: any, depth = 0): any => {
      if (depth > 5) return null;
      const resolved = resolveSchema(schema);
      if (!resolved) return null;

      if (resolved.example) return resolved.example;
      if (resolved.default) return resolved.default;

      if (resolved.type === 'object' || resolved.properties) {
        const obj: any = {};
        const props = resolved.properties || {};
        Object.entries(props).forEach(([key, propSchema]: [string, any]) => {
          obj[key] = generateExampleFromSchema(propSchema, depth + 1);
        });
        return obj;
      }

      if (resolved.type === 'array') {
        const items = resolved.items;
        return [generateExampleFromSchema(items, depth + 1)];
      }

      if (resolved.type === 'string') return resolved.format === 'date-time' ? new Date().toISOString() : 'string';
      if (resolved.type === 'number' || resolved.type === 'integer') return 0;
      if (resolved.type === 'boolean') return true;

      return null;
    };

    let baseUrl = '';
    if (content.servers && content.servers.length > 0) {
      baseUrl = content.servers[0].url;
    } else if (content.host) {
      baseUrl = `${content.schemes?.[0] || 'http'}://${content.host}${content.basePath || ''}`;
    }

    try {
      Object.entries(paths).forEach(([path, methods]: [string, any]) => {
        Object.entries(methods).forEach(([method, detail]: [string, any]) => {
          const upperMethod = method.toUpperCase();
          if (['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(upperMethod)) {
            // Version check
            const apiVersion = detail['x-version'] || detail.version || globalVersion;
            if (detectedVersion === null) {
              detectedVersion = apiVersion;
            } else if (detectedVersion !== apiVersion) {
              throw new Error(`Version mismatch detected: "${detectedVersion}" vs "${apiVersion}" at ${upperMethod} ${path}`);
            }

            let body = '';
            let requestParams: ApiParameter[] = [];
            
            // Try to get body from requestBody (OpenAPI 3) or parameters (Swagger 2)
            if (detail.requestBody) {
              const jsonContent = detail.requestBody.content?.['application/json'];
              if (jsonContent) {
                requestParams = parseParameters(jsonContent.schema);
                const example = jsonContent.example || (jsonContent.examples ? Object.values(jsonContent.examples)[0] : null);
                if (example) {
                  body = JSON.stringify(example, null, 2);
                } else if (jsonContent.schema) {
                  const generated = generateExampleFromSchema(jsonContent.schema);
                  body = generated ? JSON.stringify(generated, null, 2) : '{}';
                }
              }
            } else if (detail.parameters) {
              const bodyParam = detail.parameters.find((p: any) => p.in === 'body');
              if (bodyParam) {
                requestParams = parseParameters(bodyParam.schema);
                const example = bodyParam.schema?.example || bodyParam.example;
                if (example) {
                  body = JSON.stringify(example, null, 2);
                } else if (bodyParam.schema) {
                  const generated = generateExampleFromSchema(bodyParam.schema);
                  body = generated ? JSON.stringify(generated, null, 2) : '{}';
                }
              }
            }

            // Responses
            let responseParams: ApiParameter[] = [];
            const successRes = detail.responses?.['200'] || detail.responses?.['201'] || detail.responses?.default;
            if (successRes) {
              const resSchema = successRes.schema || successRes.content?.['application/json']?.schema;
              if (resSchema) {
                responseParams = parseParameters(resSchema);
              }
            }

            const action = detail.operationId || detail.summary || `${upperMethod}_${path.replace(/\//g, '_')}`;
            const tag = detail.tags && detail.tags.length > 0 ? detail.tags[0] : null;

            const fullUrl = (baseUrl + path).replace(/\/+/g, '/').replace('http:/', 'http://').replace('https:/', 'https://');
            let hostname = '';
            let pathname = path;
            try {
              const urlObj = new URL(fullUrl);
              hostname = urlObj.hostname;
              pathname = urlObj.pathname;
            } catch {
              hostname = "";
            }

            const req: ApiRequest = {
              id: Math.random().toString(36).substr(2, 9),
              name: detail.summary || detail.operationId || `${upperMethod} ${path}`,
              method: upperMethod,
              url: fullUrl,
              headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
              body: body,
              description: detail.description || '',
              version: apiVersion,
              action: action,
              requestParameters: requestParams,
              responseParameters: responseParams,
              groupName: tag || 'Default',
              routes: [
                {
                  region: "cn-beijing",
                  backendType: "http",
                  backendValue: hostname,
                  path: pathname
                }
              ]
            };

            if (tag) {
              if (!groupMap[tag]) groupMap[tag] = [];
              groupMap[tag].push(req);
            } else {
              ungroupedRequests.push(req);
            }
          }
        });
      });
    } catch (err: any) {
      alert(`Import failed: ${err.message}`);
      return;
    }

    const subGroups: ApiGroup[] = Object.entries(groupMap).map(([tagName, requests]) => ({
      id: Math.random().toString(36).substr(2, 9),
      name: tagName,
      requests,
      groups: []
    }));

    const newGroup: ApiGroup = {
      id: Date.now().toString(),
      name: content.info?.title || (filePath ? filePath.split('/').pop() : 'Swagger Import'),
      requests: ungroupedRequests,
      groups: subGroups
    };

    setGroups(prev => [...prev, newGroup]);
    setSelectedGroupId(newGroup.id);
    
    if (filePath) {
      setRecentSwaggerPaths(prev => {
        const filtered = prev.filter(p => p !== filePath);
        return [filePath, ...filtered].slice(0, 5);
      });
    }

    alert(`Successfully imported Swagger/OpenAPI: "${newGroup.name}" with ${subGroups.length} groups`);
  };

  const handleSwaggerImport = async (path?: string) => {
    try {
      let targetPath = path;
      // @ts-ignore
      if (!targetPath && window.__TAURI_INTERNALS__) {
        const selected = await open({
          filters: [{ name: 'Swagger JSON', extensions: ['json'] }]
        });
        if (selected && typeof selected === 'string') {
          targetPath = selected;
        }
      }

      if (targetPath) {
        const contentStr = await readTextFile(targetPath);
        const content = JSON.parse(contentStr);
        if (content.swagger || content.openapi) {
          processSwaggerContent(content, targetPath);
        } else {
          alert('The selected file is not a valid Swagger/OpenAPI JSON.');
        }
      }
    } catch (err) {
      console.error('Swagger import error:', err);
      alert('Failed to import Swagger file.');
    }
  };

  const mapParametersToExport = (params: ApiParameter[]): any[] => {
    return params.map((p, index) => ({
      Name: p.name,
      Type: p.mappedType,
      ParameterType: { $ref: p.ref || "" },
      Example: typeof p.example === 'object' ? JSON.stringify(p.example) : String(p.example || ""),
      Description: p.description,
      IsRequired: p.required ? 1 : 0,
      DefaultValue: "",
      IsArray: p.isArray ? 1 : 0,
      ArrayElementMaxCount: null,
      IsEnum: 0,
      EnumValue: "",
      RegPattern: "",
      MaxLength: 0,
      MinLength: 0,
      MaxValue: "",
      MinValue: "",
      IsTrailCollect: 1,
      OpenStatus: 1,
      SortNumber: index + 1,
      SplitType: 0,
      Location: 0,
      LocationMulti: "2"
    }));
  };

  const handleExport = async () => {
    if (!serviceCode) {
      alert('Please enter ServiceCode');
      return;
    }

    const exportData = {
      TemplateVersion: "1.0.0",
      ServiceCode: serviceCode,
      Version: activeRequest.version || "2025-01-01",
      ApiList: groups.flatMap(group => {
        const allReqs: ApiRequest[] = [];
        const collectReqs = (g: ApiGroup) => {
          allReqs.push(...g.requests.filter(r => selectedExportRequestIds.has(r.id)));
          g.groups?.forEach(collectReqs);
        };
        collectReqs(group);
        
        return allReqs.map(req => ({
          Action: req.action || req.name,
          NameCn: req.name,
          OperationType: 5,
          Description: req.description || "",
          IsDataIntensive: 0,
          Timeout: 30000,
          FlowControlUnit: 0,
          QpsLimit: 0,
          AccountDefaultQpsLimit: 0,
          AccountQpsLimit: "",
          DemoGroup: [
            {
              Name: "",
              Description: "",
              Request: `${req.method} ${req.url}\n\n${req.body}`,
              Response: ""
            }
          ],
          IsBroken: 0,
          EnableAccountLevelLimit: false,
          IsAuth: 1,
          IsInner: 0,
          ApiGroup: { $ref: req.groupName || group.name },
          Route: (req.routes || [
            {
              region: "cn-beijing",
              backendType: "http",
              backendValue: (() => { try { return new URL(req.url).hostname; } catch { return ""; } })(),
              path: (() => { try { return new URL(req.url).pathname; } catch { return req.url; } })(),
            }
          ]).map(r => ({
            Region: r.region,
            BackendType: r.backendType,
            BackendValue: r.backendValue,
            Path: r.path,
            ZtiState: 0,
            SubConditionRoutes: [],
            IsConditionRoute: false,
            ConditionRoutes: []
          })),
          RequestParameters: mapParametersToExport(req.requestParameters || []),
          ResponseParameters: mapParametersToExport(req.responseParameters || []),
          CommonErrorCode: [],
          ApiErrorCode: [],
          OperationObjectList: []
        }));
      })
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${serviceCode}_export_${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setIsExportModalOpen(false);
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
          if (selectedImportType === 'swagger') {
            alert('This looks like a Postman collection, but you selected Swagger. Please choose the correct format.');
            return;
          }
          const parseItems = (items: any[]): { requests: ApiRequest[], groups: ApiGroup[] } => {
            const requests: ApiRequest[] = [];
            const groups: ApiGroup[] = [];

            items.forEach(item => {
              if (item.request) {
                const req = item.request;
                requests.push({
                  id: Math.random().toString(36).substr(2, 9),
                  name: item.name || 'Imported Request',
                  method: req.method || 'GET',
                  url: typeof req.url === 'string' ? req.url : req.url?.raw || '',
                  headers: (req.header || []).map((h: any) => ({
                    key: h.key || '',
                    value: h.value || '',
                    enabled: true
                  })),
                  body: req.body?.raw || ''
                });
              } else if (item.item) {
                const result = parseItems(item.item);
                groups.push({
                  id: Math.random().toString(36).substr(2, 9),
                  name: item.name || 'Folder',
                  requests: result.requests,
                  groups: result.groups
                });
              }
            });

            return { requests, groups };
          };

          const { requests: topRequests, groups: topGroups } = parseItems(content.item);

          const newGroup: ApiGroup = {
            id: Date.now().toString(),
            name: content.info.name || 'Imported Collection',
            requests: topRequests,
            groups: topGroups
          };

          setGroups([...groups, newGroup]);
          setSelectedGroupId(newGroup.id);
          alert(`Successfully imported collection "${newGroup.name}" with nested folders`);
        } else if (content.swagger || content.openapi) {
          if (selectedImportType === 'postman') {
            alert('This looks like a Swagger/OpenAPI file, but you selected Postman. Please choose the correct format.');
            return;
          }
          processSwaggerContent(content);
        } else {
          alert('Invalid format. Please ensure it is a Postman v2.1 or Swagger/OpenAPI JSON export.');
        }
      } catch (err) {
        console.error('Import error:', err);
        alert('Failed to parse JSON file. Please check the format.');
      }
    };
    reader.readAsText(file);
    // Reset file input
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleProtoImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content) {
        setActiveRequest({ ...activeRequest, proto: content });
      }
    };
    reader.readAsText(file);
    if (protoFileInputRef.current) protoFileInputRef.current.value = '';
  };

  const handlePickProtoFile = async () => {
    try {
      const selected = await open({
        filters: [{ name: 'Protocol Buffer', extensions: ['proto'] }]
      });
      if (selected && typeof selected === 'string') {
        const content = await readTextFile(selected);
        setActiveRequest({ 
          ...activeRequest, 
          proto: content, 
          protoPath: selected 
        });
      }
    } catch (err) {
      console.error('Failed to open file:', err);
    }
  };

  const handleOpenLogs = async () => {
    console.log('handleOpenLogs clicked');
    // @ts-ignore
    if (window.__TAURI_INTERNALS__) {
      console.log('In Tauri environment, invoking open_logs');
      try {
        const path = await invoke('open_logs');
        console.log('open_logs invoked successfully, path:', path);
      } catch (err: any) {
        console.error('Failed to open logs:', err);
        const errorMsg = typeof err === 'string' ? err : JSON.stringify(err);
        if (window.confirm(`Failed to open log directory automatically.\n\nError: ${errorMsg}\n\nWould you like to copy the log path to clipboard instead?`)) {
          // Extract path from error message if possible
          const pathMatch = errorMsg.match(/Path: (.*)$/);
          const pathToCopy = pathMatch ? pathMatch[1] : 'Check app logs';
          navigator.clipboard.writeText(pathToCopy);
          alert('Path copied to clipboard!');
        }
      }
    } else {
      console.log('Not in Tauri environment');
      alert('Log directory access is only available in the desktop application.');
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, _target: 'url' | 'body' | { type: 'header', index: number, field: 'key' | 'value' }) => {
    if (autocomplete.visible) {
      const suggestions = getSuggestions();
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAutocomplete(prev => ({ ...prev, index: (prev.index + 1) % (suggestions.length || 1) }));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAutocomplete(prev => ({ ...prev, index: (prev.index - 1 + (suggestions.length || 1)) % (suggestions.length || 1) }));
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        if (suggestions.length > 0) {
          e.preventDefault();
          applySuggestion(suggestions[autocomplete.index]);
        }
      } else if (e.key === 'Escape') {
        setAutocomplete(prev => ({ ...prev, visible: false }));
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const target = e.target as HTMLTextAreaElement;
    const { selectionStart, selectionEnd, value } = target;

    if (autocomplete.visible) {
      handleInputKeyDown(e, 'body');
      if (e.defaultPrevented) return;
    }

    if ((e.metaKey || e.ctrlKey) && e.key === '/') {
      e.preventDefault();
      const lines = value.split('\n');
      const selectedLines: number[] = [];
      let currentPos = 0;

      for (let i = 0; i < lines.length; i++) {
        const lineStart = currentPos;
        const lineEnd = currentPos + lines[i].length;
        if (
          (selectionStart >= lineStart && selectionStart <= lineEnd) ||
          (selectionEnd >= lineStart && selectionEnd <= lineEnd) ||
          (lineStart >= selectionStart && lineEnd <= selectionEnd)
        ) {
          selectedLines.push(i);
        }
        currentPos = lineEnd + 1; // +1 for \n
      }

      const allCommented = selectedLines.every(idx => lines[idx].trim().startsWith('//'));
      let startOffset = 0;
      let endOffset = 0;

      const newLines = [...lines];
      selectedLines.forEach((idx, i) => {
        const line = lines[idx];
        if (allCommented) {
          // Uncomment
          newLines[idx] = line.replace(/(\s*)\/\/ ?/, '$1');
        } else {
          // Comment
          newLines[idx] = line.replace(/^(\s*)/, '$1// ');
        }
        
        const diff = newLines[idx].length - line.length;
        if (i === 0) startOffset = diff;
        endOffset += diff;
      });

      const newValue = newLines.join('\n');
      setActiveRequest({ ...activeRequest, body: newValue });

      setTimeout(() => {
        target.selectionStart = Math.max(0, selectionStart + (selectionStart === selectionEnd ? startOffset : startOffset));
        target.selectionEnd = Math.max(0, selectionEnd + endOffset);
      }, 0);
      return;
    }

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

  const renderGroupOptions = (items: ApiGroup[], level = 0): React.ReactNode[] => {
    return items.flatMap(g => [
      <option key={g.id} value={g.id}>
        {'\u00A0'.repeat(level * 3)}{level > 0 ? '↳ ' : ''}{g.name}
      </option>,
      ...(g.groups ? renderGroupOptions(g.groups, level + 1) : [])
    ]);
  };

  return (
    <div className={`flex h-screen ${theme === 'dark' ? 'dark' : ''} bg-white dark:bg-gray-900 text-gray-900 dark:text-white font-sans overflow-hidden ${isResizing ? 'cursor-col-resize select-none' : ''}`}>
      {/* Sidebar */}
      <div 
        style={{ width: sidebarWidth }}
        className="border-r border-gray-200 dark:border-gray-700 p-4 pt-12 flex flex-col shrink-0 relative"
      >
        <div 
          onMouseDown={() => setIsResizing(true)}
          className={`absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-blue-500/50 transition-colors z-20 ${isResizing ? 'bg-blue-500/50' : ''}`}
          style={{ marginRight: '-0.5px' }}
        />
        <div className="flex items-center justify-between mb-6 select-none" data-tauri-drag-region>
          <div className="flex items-center gap-2 pointer-events-none">
            <img src="/logo.png" className="w-8 h-8 rounded-lg shadow-sm" alt="Logo" />
            <h1 className="text-xl font-bold">LocalPost</h1>
          </div>
          <div className="flex gap-1">
            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={handleImport} 
              accept=".json" 
              className="hidden" 
            />
            <button 
              onClick={() => addGroup()}
              className="p-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded text-gray-500 dark:text-gray-400"
              title="New Group"
            >
              <FolderPlus size={18} />
            </button>
            <button 
              onClick={() => openTab({
                id: Date.now().toString(),
                name: 'New Request',
                method: 'GET',
                url: '',
                headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
                body: '',
                service: '',
                grpcMethod: '',
                proto: '',
              })}
              className="p-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded text-gray-500 dark:text-gray-400"
              title="New Request"
            >
              <Plus size={20} />
            </button>
          </div>
        </div>
        
        <div className="flex-1 overflow-y-auto">
          {isAddingGroup && !parentGroupId && (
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

          <div className="space-y-1">
            {groups.map(group => (
              <GroupItem 
                key={group.id}
                group={group}
                activeRequest={activeRequest}
                setActiveRequest={setActiveRequest}
                openTab={openTab}
                selectedGroupId={selectedGroupId}
                setSelectedGroupId={setSelectedGroupId}
                expandedGroups={expandedGroups}
                toggleGroup={toggleGroup}
                addGroup={addGroup}
                addRequest={addRequest}
                deleteGroup={deleteGroup}
                duplicateRequest={duplicateRequest}
                moveRequest={moveRequest}
                setGroups={setGroups}
                groups={groups}
                isAddingGroup={isAddingGroup}
                parentGroupId={parentGroupId}
                newGroupName={newGroupName}
                setNewGroupName={setNewGroupName}
                handleAddGroup={handleAddGroup}
                setIsAddingGroup={setIsAddingGroup}
                loadingIds={loadingIds}
              />
            ))}
          </div>
        </div>

        {/* Sidebar Footer */}
        <div className="mt-auto pt-4 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between px-2 pb-4 bg-inherit">
          <div className="flex gap-3 flex-wrap">
            <button 
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded text-gray-500 dark:text-gray-400 cursor-pointer transition-colors z-10"
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button 
              onClick={() => {
                console.log('Terminal button clicked');
                handleOpenLogs();
              }}
              className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded text-gray-500 dark:text-gray-400 cursor-pointer transition-colors z-10"
              title="Open Log Directory"
            >
              <Terminal size={18} />
            </button>
            <button 
              onClick={() => setIsExportModalOpen(true)}
              className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded text-gray-500 dark:text-gray-400 cursor-pointer transition-colors z-10"
              title="Export to Custom JSON"
            >
              <Upload size={18} />
            </button>
            <div className="relative">
              <button 
                onClick={() => setIsImportMenuOpen(!isImportMenuOpen)}
                className={`p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded text-gray-500 dark:text-gray-400 cursor-pointer transition-colors z-10 ${isImportMenuOpen ? 'bg-gray-100 dark:bg-gray-800 text-blue-500' : ''}`}
                title="Import"
              >
                <Download size={18} />
              </button>
              
              {isImportMenuOpen && (
                <div className="absolute bottom-full mb-2 left-0 w-48 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded shadow-xl py-1 z-50 animate-in fade-in slide-in-from-bottom-2 duration-200">
                  <div className="px-3 py-1 text-[10px] font-bold text-gray-400 uppercase tracking-wider border-b border-gray-100 dark:border-gray-700 mb-1">
                    Select Format
                  </div>
                  <button 
                    onClick={() => {
                      setSelectedImportType('postman');
                      setIsImportMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full text-left px-3 py-2 text-xs hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center gap-2 transition-colors"
                  >
                    <div className="w-1.5 h-1.5 rounded-full bg-orange-500" />
                    Postman Collection
                  </button>
                  <button 
                    onClick={() => {
                      setSelectedImportType('swagger');
                      setIsImportMenuOpen(false);
                      // @ts-ignore
                      if (window.__TAURI_INTERNALS__) {
                        handleSwaggerImport();
                      } else {
                        fileInputRef.current?.click();
                      }
                    }}
                    className="w-full text-left px-3 py-2 text-xs hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center gap-2 transition-colors"
                  >
                    <div className="w-1.5 h-1.5 rounded-full bg-green-500" />
                    Swagger / OpenAPI
                  </button>

                  {recentSwaggerPaths.length > 0 && (
                    <>
                      <div className="px-3 py-1 text-[10px] font-bold text-gray-400 uppercase tracking-wider border-t border-gray-100 dark:border-gray-700 mt-1">
                        Recent Swagger
                      </div>
                      {recentSwaggerPaths.map(path => (
                        <button 
                          key={path}
                          onClick={() => {
                            setIsImportMenuOpen(false);
                            handleSwaggerImport(path);
                          }}
                          className="w-full text-left px-3 py-1.5 text-[10px] hover:bg-gray-50 dark:hover:bg-gray-700 text-gray-500 dark:text-gray-400 truncate flex items-center gap-2 transition-colors"
                          title={path}
                        >
                          <Clock size={10} className="shrink-0" />
                          <span className="truncate">{path.split('/').pop()}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="text-[10px] text-gray-400 dark:text-gray-600 font-medium pr-2 whitespace-nowrap">
            v0.1.0
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Tabs Bar & Env Selector */}
        <div className="flex items-center justify-between bg-gray-50 dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 pt-10 px-2" data-tauri-drag-region>
          <div className="flex-1 flex overflow-x-auto no-scrollbar">
            {tabs.map((tab) => (
              <div 
                key={tab.id}
                onClick={() => {
                  setActiveTabId(tab.id);
                  setActiveRequest(tab);
                  const gid = findGroupIdByRequestId(tab.id, groups);
                  if (gid) setSelectedGroupId(gid);
                }}
                className={`flex items-center gap-2 px-4 py-2 border-r border-gray-200 dark:border-gray-700 cursor-pointer min-w-[120px] max-w-[200px] group transition-colors ${activeTabId === tab.id ? 'bg-white dark:bg-gray-800' : 'hover:bg-gray-100 dark:hover:bg-gray-800/50'}`}
              >
                <span className={`text-[9px] font-bold shrink-0 ${
                  tab.method === 'GET' ? 'text-green-600' : 
                  tab.method === 'POST' ? 'text-yellow-600' : 
                  tab.method === 'PUT' ? 'text-blue-600' : 
                  tab.method === 'DELETE' ? 'text-red-600' : 'text-gray-500'
                }`}>{tab.method}</span>
                <span className={`text-xs truncate flex-1 ${activeTabId === tab.id ? 'font-medium' : 'text-gray-500'}`}>{tab.name}</span>
                <div className="flex gap-0.5 group-hover:opacity-100 opacity-0 transition-opacity">
                  <button 
                    onClick={(e) => duplicateTab(tab, e)}
                    className="p-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-400"
                    title="Duplicate Tab"
                  >
                    <Copy size={12} />
                  </button>
                  <button 
                    onClick={(e) => closeTab(tab.id, e)}
                    className="p-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-400"
                    title="Close Tab"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            ))}
            <button 
              onClick={() => openTab({
                id: Date.now().toString(),
                name: 'New Request',
                method: 'GET',
                url: '',
                headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
                body: '',
              })}
              className="p-3 text-gray-400 hover:text-blue-500 hover:bg-gray-100 dark:hover:bg-gray-800/50 transition-colors"
              title="New Tab"
            >
              <Plus size={16} />
            </button>
          </div>

          {/* Environments Selector (Moved to Header) */}
          <div className="flex items-center gap-2 pl-4 border-l border-gray-200 dark:border-gray-700 py-1 mb-1">
            <div className="flex items-center gap-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 shadow-sm">
              <Globe size={12} className="text-gray-400" />
              <select 
                value={activeEnvId}
                onChange={(e) => setActiveEnvId(e.target.value)}
                className="bg-transparent text-xs outline-none min-w-[100px] max-w-[150px] cursor-pointer"
              >
                {environments.map(env => (
                  <option key={env.id} value={env.id}>{env.name}</option>
                ))}
              </select>
              <button 
                onClick={() => setIsEnvModalOpen(true)}
                className="text-gray-400 hover:text-blue-500 ml-1"
                title="Manage Environments"
              >
                <Settings size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Request Header */}
        <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex gap-2 select-none">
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
            <option>gRPC</option>
          </select>
          <input 
            type="text" 
            placeholder="https://api.example.com/data"
            value={activeRequest.url}
            onChange={(e) => {
              setActiveRequest({...activeRequest, url: e.target.value});
              checkAutocomplete(e.target.value, e.target.selectionStart || 0, 'url');
            }}
            onKeyDown={(e) => handleInputKeyDown(e, 'url')}
            className="flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-4 py-2 outline-none focus:border-blue-500 text-sm"
          />
          {loadingIds.has(activeRequest.id) ? (
            <button 
              onClick={() => handleCancel(activeRequest.id)}
              className="bg-red-600 hover:bg-red-700 px-6 py-2 rounded font-medium flex items-center gap-2 text-white text-sm"
            >
              Cancel
              <X size={16} />
            </button>
          ) : (
            <button 
              onClick={handleSend}
              disabled={!activeRequest.url}
              className="bg-blue-600 hover:bg-blue-700 px-6 py-2 rounded font-medium flex items-center gap-2 disabled:opacity-50 text-white text-sm"
            >
              Send
              <Send size={16} />
            </button>
          )}
          {activeRequest.method === 'gRPC' ? (
            <button 
              onClick={copyAsGrpcurl}
              className="border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 p-2 rounded text-sm flex items-center gap-1"
              title="Copy as grpcurl"
            >
              <Terminal size={16} className="text-blue-500" />
            </button>
          ) : (
            <button 
              onClick={copyAsCurl}
              className="border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 p-2 rounded text-sm flex items-center gap-1"
              title="Copy as cURL"
            >
              <Terminal size={16} />
            </button>
          )}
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
                  onChange={(e) => moveRequest(activeRequest.id, e.target.value)}
                  className="w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-3 py-1 outline-none focus:border-blue-500 text-sm"
                >
                  {renderGroupOptions(groups)}
                </select>
              </div>
            </div>

            {activeRequest.description && (
              <div className="bg-amber-50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-900/30 rounded p-2 text-[10px] text-amber-700 dark:text-amber-400 italic">
                {activeRequest.description}
              </div>
            )}

            {activeRequest.method === 'gRPC' && (
              <div className="space-y-4 p-4 bg-blue-50/30 dark:bg-blue-900/10 rounded-lg border border-blue-100 dark:border-blue-900/30">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-bold text-blue-600 dark:text-blue-400 uppercase mb-2 block">Service Name</label>
                    {parsedServices.length > 0 ? (
                      <select 
                        value={activeRequest.service || ''}
                        onChange={(e) => setActiveRequest({...activeRequest, service: e.target.value, grpcMethod: ''})}
                        className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-3 py-1 text-sm outline-none focus:border-blue-500"
                      >
                        <option value="">Select Service</option>
                        {parsedServices.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
                      </select>
                    ) : (
                      <input 
                        placeholder="e.g. helloworld.Greeter"
                        value={activeRequest.service || ''}
                        onChange={(e) => setActiveRequest({...activeRequest, service: e.target.value})}
                        className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-3 py-1 text-sm outline-none focus:border-blue-500"
                      />
                    )}
                  </div>
                  <div>
                    <label className="text-xs font-bold text-blue-600 dark:text-blue-400 uppercase mb-2 block">Method Name</label>
                    {activeRequest.service && parsedServices.find(s => s.name === activeRequest.service) ? (
                      <select 
                        value={activeRequest.grpcMethod || ''}
                        onChange={(e) => setActiveRequest({...activeRequest, grpcMethod: e.target.value})}
                        className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-3 py-1 text-sm outline-none focus:border-blue-500"
                      >
                        <option value="">Select Method</option>
                        {parsedServices.find(s => s.name === activeRequest.service)?.methods.map(m => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    ) : (
                      <input 
                        placeholder="e.g. SayHello"
                        value={activeRequest.grpcMethod || ''}
                        onChange={(e) => setActiveRequest({...activeRequest, grpcMethod: e.target.value})}
                        className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-3 py-1 text-sm outline-none focus:border-blue-500"
                      />
                    )}
                  </div>
                </div>
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <label className="text-xs font-bold text-blue-600 dark:text-blue-400 uppercase block">Proto Definition</label>
                    <div className="flex gap-2">
                      {activeRequest.protoPath && (
                        <button 
                          onClick={() => setActiveRequest({...activeRequest, protoPath: '', proto: '', service: '', grpcMethod: ''})}
                          className="text-[10px] text-red-500 hover:text-red-600 font-medium"
                        >
                          Clear
                        </button>
                      )}
                      <input 
                        type="file" 
                        ref={protoFileInputRef} 
                        onChange={handleProtoImport} 
                        accept=".proto" 
                        className="hidden" 
                      />
                    </div>
                  </div>
                  <div 
                    onClick={() => {
                      // @ts-ignore
                      if (window.__TAURI_INTERNALS__) handlePickProtoFile();
                      else protoFileInputRef.current?.click();
                    }}
                    className="w-full border-2 border-dashed border-blue-200 dark:border-blue-900/50 rounded-lg p-4 flex flex-col items-center justify-center gap-2 cursor-pointer hover:bg-blue-50/50 dark:hover:bg-blue-900/10 transition-colors"
                  >
                    <Upload size={20} className="text-blue-500" />
                    <div className="text-xs text-blue-600 dark:text-blue-400 font-medium">
                      {activeRequest.protoPath ? 'Change Proto File' : 'Choose Proto File'}
                    </div>
                    {activeRequest.protoPath && (
                      <div className="text-[10px] text-gray-400 dark:text-gray-500 break-all text-center max-w-full px-2" title={activeRequest.protoPath}>
                        {activeRequest.protoPath}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-2">
                <div 
                  className="flex items-center gap-2 cursor-pointer select-none group/header"
                  onClick={() => setIsHeadersExpanded(!isHeadersExpanded)}
                >
                  <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase cursor-pointer">Headers</label>
                  <span className="text-gray-400 group-hover/header:text-gray-600 dark:group-hover/header:text-gray-300">
                    {isHeadersExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </span>
                  {!isHeadersExpanded && activeRequest.headers.filter(h => h.key).length > 0 && (
                    <span className="text-[10px] text-gray-400 dark:text-gray-500 font-normal lowercase">
                      ({activeRequest.headers.filter(h => h.key).length} keys)
                    </span>
                  )}
                </div>
                {isHeadersExpanded && (
                  <div className="flex gap-2">
                    <button 
                      onClick={(e) => {
                        e.stopPropagation();
                        navigator.clipboard.writeText(headersToString(activeRequest.headers));
                        alert('Headers copied to clipboard!');
                      }}
                      className="text-[10px] text-gray-500 hover:text-blue-500 flex items-center gap-1"
                      title="Copy all headers"
                    >
                      <Copy size={12} /> Copy
                    </button>
                    <button 
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isHeadersBulkMode) {
                          // Switching back to table mode
                        } else {
                          setHeadersBulkText(headersToString(activeRequest.headers));
                        }
                        setIsHeadersBulkMode(!isHeadersBulkMode);
                      }}
                      className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      {isHeadersBulkMode ? 'Table Edit' : 'Bulk Edit'}
                    </button>
                  </div>
                )}
              </div>
              
              {isHeadersExpanded && (
                isHeadersBulkMode ? (
                  <textarea
                    value={headersBulkText}
                    onChange={(e) => {
                      setHeadersBulkText(e.target.value);
                      setActiveRequest({ ...activeRequest, headers: stringToHeaders(e.target.value) });
                    }}
                    placeholder="Key: Value (Use // to comment out)"
                    className="w-full h-32 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded p-2 text-xs font-mono outline-none focus:border-blue-500"
                    spellCheck={false}
                  />
                ) : (
                  <>
                    <div className="space-y-1 mb-2">
                      {activeRequest.headers.map((h, i) => (
                        <div 
                          key={i} 
                          className={`flex gap-2 items-center p-1 rounded transition-colors ${selectedHeaderIndices.has(i) ? 'bg-blue-50 dark:bg-blue-900/20' : ''}`}
                        >
                          <div 
                            className="w-5 text-[10px] text-gray-400 select-none cursor-pointer hover:text-blue-500 font-mono text-center"
                            onClick={(e) => handleHeaderRowClick(e, i)}
                          >
                            {i + 1}
                          </div>
                          <input 
                            type="checkbox"
                            checked={h.enabled !== false}
                            onChange={(e) => {
                              const newHeaders = [...activeRequest.headers];
                              newHeaders[i].enabled = e.target.checked;
                              setActiveRequest({...activeRequest, headers: newHeaders});
                            }}
                            className="custom-checkbox w-4 h-4 shrink-0"
                          />
                          <input 
                            placeholder="Key"
                            value={h.key}
                            onFocus={() => {
                              if (!selectedHeaderIndices.has(i)) {
                                setSelectedHeaderIndices(new Set([i]));
                                setLastSelectedHeaderIndex(i);
                              }
                            }}
                            onPaste={(e) => handleHeaderPaste(e, i, 'key')}
                            onChange={(e) => {
                              const newHeaders = [...activeRequest.headers];
                              newHeaders[i].key = e.target.value;
                              setActiveRequest({...activeRequest, headers: newHeaders});
                              checkAutocomplete(e.target.value, e.target.selectionStart || 0, { type: 'header', index: i, field: 'key' });
                            }}
                            onKeyDown={(e) => handleInputKeyDown(e, { type: 'header', index: i, field: 'key' })}
                            className={`flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm ${h.enabled === false ? 'opacity-50 grayscale' : ''}`}
                          />
                          <input 
                            placeholder="Value"
                            value={h.value}
                            onFocus={() => {
                              if (!selectedHeaderIndices.has(i)) {
                                setSelectedHeaderIndices(new Set([i]));
                                setLastSelectedHeaderIndex(i);
                              }
                            }}
                            onPaste={(e) => handleHeaderPaste(e, i, 'value')}
                            onChange={(e) => {
                              const newHeaders = [...activeRequest.headers];
                              newHeaders[i].value = e.target.value;
                              setActiveRequest({...activeRequest, headers: newHeaders});
                              checkAutocomplete(e.target.value, e.target.selectionStart || 0, { type: 'header', index: i, field: 'value' });
                            }}
                            onKeyDown={(e) => handleInputKeyDown(e, { type: 'header', index: i, field: 'value' })}
                            className={`flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-sm ${h.enabled === false ? 'opacity-50 grayscale' : ''}`}
                          />
                          <button onClick={() => {
                            const newHeaders = activeRequest.headers.filter((_, idx) => idx !== i);
                            setActiveRequest({...activeRequest, headers: newHeaders});
                          }} className="text-gray-400 dark:text-gray-500 hover:text-red-500 dark:hover:text-red-400 shrink-0">
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                    <button 
                      onClick={() => setActiveRequest({...activeRequest, headers: [...activeRequest.headers, {key: '', value: '', enabled: true}]})}
                      className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 flex items-center gap-1"
                    >
                      <Plus size={12} /> Add Header
                    </button>
                  </>
                )
              )}
            </div>

            {/* Routes Section */}
            <div>
              <div 
                className="flex items-center gap-2 cursor-pointer select-none mb-2 group/route"
                onClick={() => setIsRouteExpanded(!isRouteExpanded)}
              >
                <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase cursor-pointer">Route</label>
                <span className="text-gray-400 group-hover/route:text-gray-600 dark:group-hover/route:text-gray-300">
                  {isRouteExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </span>
              </div>
              
              {isRouteExpanded && (
                <div className="space-y-3 p-3 bg-gray-50 dark:bg-gray-800/50 rounded border border-gray-200 dark:border-gray-700">
                  {(activeRequest.routes || [{ region: 'cn-beijing', backendType: 'http', backendValue: '', path: '' }]).map((route, idx) => (
                    <div key={idx} className="space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-gray-400 uppercase font-bold mb-1 block">Region</label>
                          <input 
                            value={route.region}
                            onChange={(e) => {
                              const newRoutes = [...(activeRequest.routes || [{ region: 'cn-beijing', backendType: 'http', backendValue: '', path: '' }])];
                              newRoutes[idx].region = e.target.value;
                              setActiveRequest({ ...activeRequest, routes: newRoutes });
                            }}
                            className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-xs outline-none"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-gray-400 uppercase font-bold mb-1 block">Backend Type</label>
                          <input 
                            value={route.backendType}
                            onChange={(e) => {
                              const newRoutes = [...(activeRequest.routes || [{ region: 'cn-beijing', backendType: 'http', backendValue: '', path: '' }])];
                              newRoutes[idx].backendType = e.target.value;
                              setActiveRequest({ ...activeRequest, routes: newRoutes });
                            }}
                            className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-xs outline-none"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="text-[10px] text-gray-400 uppercase font-bold mb-1 block">Backend Value</label>
                        <input 
                          value={route.backendValue}
                          onChange={(e) => {
                            const newRoutes = [...(activeRequest.routes || [{ region: 'cn-beijing', backendType: 'http', backendValue: '', path: '' }])];
                            newRoutes[idx].backendValue = e.target.value;
                            setActiveRequest({ ...activeRequest, routes: newRoutes });
                          }}
                          className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-xs outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-gray-400 uppercase font-bold mb-1 block">Path</label>
                        <input 
                          value={route.path}
                          onChange={(e) => {
                            const newRoutes = [...(activeRequest.routes || [{ region: 'cn-beijing', backendType: 'http', backendValue: '', path: '' }])];
                            newRoutes[idx].path = e.target.value;
                            setActiveRequest({ ...activeRequest, routes: newRoutes });
                          }}
                          className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-xs outline-none"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className={`flex flex-col ${isBodyExpanded ? 'flex-1 min-h-[200px]' : ''}`}>
              <div className="flex justify-between items-center mb-2">
                <div 
                  className="flex items-center gap-2 cursor-pointer select-none group/body"
                  onClick={() => setIsBodyExpanded(!isBodyExpanded)}
                >
                  <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase cursor-pointer">Body (JSON)</label>
                  <span className="text-gray-400 group-hover/body:text-gray-600 dark:group-hover/body:text-gray-300">
                    {isBodyExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </span>
                </div>
                {isBodyExpanded && (
                  jsonError ? (
                    <span className="text-[10px] text-red-500 dark:text-red-400 flex items-center gap-1">
                      <AlertCircle size={10} /> {jsonError}
                    </span>
                  ) : activeRequest.body && (
                    <span className="text-[10px] text-green-600 dark:text-green-400 flex items-center gap-1">
                      <Check size={10} /> Valid JSON
                    </span>
                  )
                )}
              </div>
              
              {isBodyExpanded && (
                <>
                  <div className={`relative flex-1 w-full bg-gray-50 dark:bg-gray-800 border ${jsonError ? 'border-red-500' : 'border-gray-200 dark:border-gray-700'} rounded overflow-hidden`}>
                    <pre 
                      ref={preRef}
                      className="absolute inset-0 p-3 m-0 font-mono text-sm leading-6 pointer-events-none whitespace-pre-wrap break-all overflow-hidden"
                      style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace' }}
                      dangerouslySetInnerHTML={{ __html: highlightJson(activeRequest.body) + (activeRequest.body.endsWith('\n') ? ' ' : '') }}
                    />
                    <textarea 
                      value={activeRequest.body}
                      onChange={(e) => {
                        setActiveRequest({...activeRequest, body: e.target.value});
                        validateJson(e.target.value);
                        checkAutocomplete(e.target.value, e.target.selectionStart, 'body');
                      }}
                      onKeyDown={handleKeyDown}
                      onScroll={handleScroll}
                      className="absolute inset-0 w-full h-full p-3 m-0 font-mono text-sm leading-6 bg-transparent border-none outline-none resize-none caret-gray-900 dark:caret-white text-transparent selection:bg-blue-200/50 dark:selection:bg-blue-900/50 whitespace-pre-wrap break-all overflow-y-auto"
                      style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace' }}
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
                      } catch {}
                    }}
                    className="mt-2 text-xs text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white self-end bg-gray-100 dark:bg-gray-800 px-2 py-1 rounded"
                  >
                    Format JSON
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="w-1/2 p-4 flex flex-col overflow-hidden bg-gray-100 dark:bg-gray-950">
            <div 
              className="flex items-center gap-2 cursor-pointer select-none mb-2 group/res"
              onClick={() => setIsResponseExpanded(!isResponseExpanded)}
            >
              <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase cursor-pointer">Response</label>
              <span className="text-gray-400 group-hover/res:text-gray-600 dark:group-hover/res:text-gray-300">
                {isResponseExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </div>
            
            {isResponseExpanded && (
              responses[activeRequest.id] ? (
                <div className="flex-1 flex flex-col overflow-hidden">
                  <div className="flex justify-between items-center mb-2">
                    <div className="flex flex-col">
                      <div className="flex items-center gap-3">
                        <span className={`text-sm font-bold ${responses[activeRequest.id].status < 400 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                          Status: {responses[activeRequest.id].status} {responses[activeRequest.id].statusText}
                        </span>
                        {responses[activeRequest.id].duration !== undefined && (
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            Time: {Math.round(responses[activeRequest.id].duration)} ms
                          </span>
                        )}
                      </div>
                      {responses[activeRequest.id].status >= 400 && activeRequest.url.includes('localhost') && (
                        <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                          Tip: If connection was reset, try using 127.0.0.1 instead of localhost
                        </span>
                      )}
                    </div>
                    <button 
                      onClick={() => {
                        const data = responses[activeRequest.id].data;
                        const text = typeof data === 'object' ? JSON.stringify(data, null, 2) : String(data);
                        navigator.clipboard.writeText(text);
                        alert('Response copied to clipboard!');
                      }}
                      className="text-xs text-gray-500 hover:text-blue-500 flex items-center gap-1 bg-gray-50 dark:bg-gray-800 px-2 py-1 rounded border border-gray-200 dark:border-gray-700"
                    >
                      <Copy size={12} /> Copy
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded p-3 font-mono text-sm">
                    {typeof responses[activeRequest.id].data === 'object' && responses[activeRequest.id].data !== null ? (
                      <JsonView data={responses[activeRequest.id].data} isStreaming={responses[activeRequest.id].isStreaming} />
                    ) : (
                      <div className="whitespace-pre-wrap break-words text-red-500 dark:text-red-400">
                        {String(responses[activeRequest.id].data)}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center text-gray-400 dark:text-gray-600 italic">
                  {loadingIds.has(activeRequest.id) ? 'Sending request...' : 'Enter URL and click Send to see response'}
                </div>
              )
            )}
          </div>
        </div>
      </div>

      <EnvironmentModal 
        isOpen={isEnvModalOpen} 
        onClose={() => setIsEnvModalOpen(false)}
        environments={environments}
        setEnvironments={setEnvironments}
        setDeleteConfirm={setDeleteConfirm}
      />

      <ExportModal 
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        serviceCode={serviceCode}
        setServiceCode={setServiceCode}
        onExport={handleExport}
        groups={groups}
        selectedRequestIds={selectedExportRequestIds}
        setSelectedRequestIds={setSelectedExportRequestIds}
      />

      <ConfirmDeleteModal 
        isOpen={!!deleteConfirm}
        onClose={() => setDeleteConfirm(null)}
        onConfirm={handleConfirmDelete}
        title={`Delete ${deleteConfirm?.type === 'group' ? 'Group' : 'Environment'}`}
        message={`Are you sure you want to delete this ${deleteConfirm?.type === 'group' ? 'group and all its contents' : 'environment'}? This action cannot be undone.`}
      />

      {autocomplete.visible && (
        <AutocompleteDropdown 
          suggestions={getSuggestions()} 
          activeIndex={autocomplete.index}
          onSelect={applySuggestion}
          target={autocomplete.target}
          x={autocomplete.x}
          y={autocomplete.y}
        />
      )}
    </div>
  );
};

const AutocompleteDropdown: React.FC<{
  suggestions: string[];
  activeIndex: number;
  onSelect: (s: string) => void;
  target: any;
  x: number;
  y: number;
}> = ({ suggestions, activeIndex, onSelect, x, y }) => {
  if (suggestions.length === 0) return null;

  const isVariable = /\{\{[^{}]*$/.test((document.activeElement as HTMLInputElement | HTMLTextAreaElement)?.value.substring(0, (document.activeElement as HTMLInputElement | HTMLTextAreaElement)?.selectionStart || 0) || '');

  return (
    <div 
      className="fixed z-[100] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded shadow-xl max-h-48 overflow-y-auto min-w-[150px]"
      style={{
        top: `${y}px`,
        left: `${x}px`,
      }}
    >
      {suggestions.map((s, i) => (
        <div 
          key={s}
          onClick={() => onSelect(s)}
          className={`px-3 py-1.5 text-sm cursor-pointer border-b border-gray-100 dark:border-gray-700 last:border-0 flex items-center gap-2 ${i === activeIndex ? 'bg-blue-600 text-white' : 'hover:bg-gray-100 dark:hover:bg-gray-700'}`}
        >
          <span className="text-xs text-blue-500 font-bold">{isVariable ? 'V' : 'H'}</span>
          <span className="truncate">{s}</span>
        </div>
      ))}
    </div>
  );
};

const EnvironmentModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  environments: Environment[];
  setEnvironments: (envs: Environment[]) => void;
  setDeleteConfirm: (val: { type: 'group' | 'env', id: string } | null) => void;
}> = ({ isOpen, onClose, environments, setEnvironments, setDeleteConfirm }) => {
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
    setDeleteConfirm({ type: 'env', id });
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

const JsonTree: React.FC<{ data: any, isLast?: boolean }> = ({ data, isLast = true }) => {
  const [isExpanded, setIsExpanded] = useState(true);
  const isObject = data !== null && typeof data === 'object';
  const isArray = Array.isArray(data);

  if (!isObject) {
    let cls = 'text-blue-600 dark:text-blue-400'; // number
    let val = String(data);

    if (typeof data === 'string') {
      cls = 'text-green-600 dark:text-green-400';
      val = `"${data}"`;
    } else if (typeof data === 'boolean') {
      cls = 'text-orange-600 dark:text-orange-400';
    } else if (data === null) {
      cls = 'text-gray-500';
      val = 'null';
    }

    return (
      <span className="inline-flex">
        <span className={cls}>{val}</span>
        {!isLast && <span className="text-gray-500">,</span>}
      </span>
    );
  }

  const keys = Object.keys(data);
  const isEmpty = keys.length === 0;
  const opening = isArray ? '[' : '{';
  const closing = isArray ? ']' : '}';

  if (isEmpty) {
    return <span className="text-gray-500">{opening}{closing}{!isLast && ','}</span>;
  }

  return (
    <div className="inline-block w-full">
      <div 
        className="flex items-center gap-1 cursor-pointer hover:bg-gray-100 dark:hover:bg-white/5 rounded px-1 -ml-1 select-none w-fit"
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <span className="text-gray-400">
          {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
        <span className="text-gray-500">{opening}</span>
        {!isExpanded && (
          <>
            <span className="text-gray-400 italic text-[10px] mx-1">
              {isArray ? `${data.length} items` : `${keys.length} keys`}
            </span>
            <span className="text-gray-500">{closing}{!isLast && ','}</span>
          </>
        )}
      </div>
      {isExpanded && (
        <>
          <div className="ml-4 border-l border-gray-100 dark:border-gray-800/50 pl-3">
            {isArray ? (
              data.map((val, i) => (
                <div key={i}>
                  <JsonTree data={val} isLast={i === data.length - 1} />
                </div>
              ))
            ) : (
              keys.map((key, i) => (
                <div key={key} className="flex gap-1 flex-wrap">
                  <span className="text-purple-600 dark:text-purple-400 font-bold whitespace-nowrap">"{key}":</span>
                  <JsonTree data={data[key]} isLast={i === keys.length - 1} />
                </div>
              ))
            )}
          </div>
          <div className="text-gray-500">{closing}{!isLast && ','}</div>
        </>
      )}
    </div>
  );
};

const JsonView: React.FC<{ data: any, isStreaming?: boolean }> = ({ data, isStreaming }) => {
  if (isStreaming && Array.isArray(data)) {
    return (
      <div className="space-y-4">
        {data.map((chunk: GrpcChunk, i) => (
          <div key={i} className="border-l-2 border-blue-500 pl-3 py-1 bg-blue-50/10 rounded-r">
            <div className="flex items-center gap-2 mb-1 text-[10px] text-blue-500 font-mono">
              <Clock size={10} />
              <span>{chunk.timestamp}</span>
            </div>
            {Array.isArray(chunk.data) ? (
              <div className="space-y-2">
                {chunk.data.map((item, j) => (
                  <div 
                    key={j} 
                    className="text-sm leading-6 break-words whitespace-pre-wrap font-mono border-t border-blue-100/50 dark:border-blue-900/20 first:border-t-0 pt-1 first:pt-0"
                    style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace' }}
                  >
                    <JsonTree data={item} />
                  </div>
                ))}
              </div>
            ) : (
              <div 
                className="text-sm leading-6 break-words whitespace-pre-wrap font-mono"
                style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace' }}
              >
                <JsonTree data={chunk.data} />
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div 
      className="text-sm leading-6 break-words whitespace-pre-wrap font-mono"
      style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace' }}
    >
      <JsonTree data={data} />
    </div>
  );
};

const GroupItem: React.FC<{
  group: ApiGroup;
  activeRequest: ApiRequest;
  setActiveRequest: (req: ApiRequest) => void;
  openTab: (req: ApiRequest) => void;
  selectedGroupId: string;
  setSelectedGroupId: (id: string) => void;
  expandedGroups: Set<string>;
  toggleGroup: (id: string) => void;
  addGroup: (parentId: string) => void;
  addRequest: (groupId: string) => void;
  deleteGroup: (id: string) => void;
  duplicateRequest: (groupId: string, req: ApiRequest) => void;
  moveRequest: (requestId: string, targetGroupId: string, targetIndex?: number) => void;
  setGroups: React.Dispatch<React.SetStateAction<ApiGroup[]>>;
  groups: ApiGroup[];
  isAddingGroup: boolean;
  parentGroupId: string | null;
  newGroupName: string;
  setNewGroupName: (name: string) => void;
  handleAddGroup: () => void;
  setIsAddingGroup: (val: boolean) => void;
  loadingIds: Set<string>;
}> = ({ 
  group, activeRequest, setActiveRequest, openTab, selectedGroupId, setSelectedGroupId, 
  expandedGroups, toggleGroup, addGroup, addRequest, deleteGroup, duplicateRequest, 
  moveRequest, setGroups, groups, isAddingGroup, parentGroupId, newGroupName, 
  setNewGroupName, handleAddGroup, setIsAddingGroup, loadingIds
}) => {
  const isExpanded = expandedGroups.has(group.id);
  const [isDragOverGroup, setIsDragOverGroup] = useState(false);
  const [dragOverReqId, setDragOverReqId] = useState<string | null>(null);
  const [dragOverPos, setDragOverReqPos] = useState<'before' | 'after' | null>(null);

  const handleDragOverReq = (e: React.DragEvent, reqId: string, _index: number) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const relativeY = e.clientY - rect.top;
    const isTopHalf = relativeY < rect.height / 2;

    setDragOverReqId(reqId);
    setDragOverReqPos(isTopHalf ? 'before' : 'after');
    setIsDragOverGroup(false);
  };

  const handleDropReq = (e: React.DragEvent, targetIndex: number) => {
    e.preventDefault();
    e.stopPropagation();
    
    const requestId = e.dataTransfer.getData('text/plain') || draggedRequestId;
    const finalIndex = dragOverPos === 'after' ? targetIndex + 1 : targetIndex;
    
    console.log(`[Drop] Request ${requestId} to group ${group.id} at index ${finalIndex}`);
    
    setDragOverReqId(null);
    setDragOverReqPos(null);
    draggedRequestId = null;
    
    if (requestId) {
      moveRequest(requestId, group.id, finalIndex);
    }
  };

  return (
    <div 
      className="mb-1"
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if ((e.target as HTMLElement).closest('.group-folder-header')) {
          setIsDragOverGroup(true);
          setDragOverReqId(null);
        }
      }}
      onDragLeave={() => setIsDragOverGroup(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOverGroup(false);
        const requestId = e.dataTransfer.getData('text/plain') || draggedRequestId;
        console.log(`[Drop Group] Dropped ${requestId} onto group ${group.id}`);
        draggedRequestId = null;
        if (requestId) {
          moveRequest(requestId, group.id);
        }
      }}
    >
      <div className={`flex items-center justify-between p-2 rounded cursor-pointer group/item group-folder-header ${selectedGroupId === group.id ? 'bg-blue-50/50 dark:bg-blue-900/20' : 'hover:bg-gray-100 dark:hover:bg-gray-800'} ${isDragOverGroup ? 'ring-2 ring-blue-500 ring-inset bg-blue-50/30' : ''}`}>
        <div className="flex items-center gap-1 flex-1 truncate" onClick={() => { toggleGroup(group.id); setSelectedGroupId(group.id); }}>
          <span className="text-gray-400">
            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
          <Folder size={16} className={selectedGroupId === group.id ? 'text-blue-500' : 'text-gray-400'} />
          <span className={`text-sm truncate ${selectedGroupId === group.id ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-gray-700 dark:text-gray-300'}`}>
            {group.name}
          </span>
        </div>
        <div className="flex gap-1 opacity-0 group-hover/item:opacity-100 transition-opacity">
          <button onClick={(e) => { e.stopPropagation(); addRequest(group.id); }} className="p-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded text-gray-400 hover:text-green-500" title="Add Request">
            <Plus size={12} />
          </button>
          <button onClick={(e) => { e.stopPropagation(); addGroup(group.id); }} className="p-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded text-gray-400 hover:text-blue-500" title="Add Sub-group">
            <FolderPlus size={12} />
          </button>
          {group.id !== 'default' && (
            <button onClick={(e) => { e.stopPropagation(); deleteGroup(group.id); }} className="p-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded text-gray-400 hover:text-red-500" title="Delete Group">
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      {isExpanded && (
        <div className="ml-4 border-l border-gray-100 dark:border-gray-800 pl-2 mt-1 space-y-1">
          {isAddingGroup && parentGroupId === group.id && (
            <div className="p-2 bg-gray-50 dark:bg-gray-800 rounded border border-blue-500">
              <input autoFocus placeholder="Sub-group Name" value={newGroupName} onChange={(e) => setNewGroupName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleAddGroup(); if (e.key === 'Escape') setIsAddingGroup(false); }} className="w-full bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded px-2 py-1 text-xs outline-none" />
            </div>
          )}

          {group.groups?.map(subGroup => (
            <GroupItem key={subGroup.id} group={subGroup} activeRequest={activeRequest} setActiveRequest={setActiveRequest} openTab={openTab} selectedGroupId={selectedGroupId} setSelectedGroupId={setSelectedGroupId} expandedGroups={expandedGroups} toggleGroup={toggleGroup} addGroup={addGroup} addRequest={addRequest} deleteGroup={deleteGroup} duplicateRequest={duplicateRequest} moveRequest={moveRequest} setGroups={setGroups} groups={groups} isAddingGroup={isAddingGroup} parentGroupId={parentGroupId} newGroupName={newGroupName} setNewGroupName={setNewGroupName} handleAddGroup={handleAddGroup} setIsAddingGroup={setIsAddingGroup} loadingIds={loadingIds} />
          ))}

          {group.requests.map((req, index) => (
            <div 
              key={req.id}
              draggable={true}
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', req.id);
                e.dataTransfer.effectAllowed = 'move';
                draggedRequestId = req.id;
                console.log(`[DragStart] Started dragging ${req.id}`);
              }}
              onDragOver={(e) => handleDragOverReq(e, req.id, index)}
              onDragLeave={() => {
                setDragOverReqId(null);
                setDragOverReqPos(null);
              }}
              onDrop={(e) => handleDropReq(e, index)}
              onDragEnd={() => {
                setDragOverReqId(null);
                setDragOverReqPos(null);
                draggedRequestId = null;
              }}
              onClick={() => {
                openTab(req);
                setSelectedGroupId(group.id);
              }}
              className={`relative cursor-pointer p-2 rounded text-xs flex justify-between items-center group/req transition-colors ${activeRequest.id === req.id ? 'bg-blue-600 text-white' : 'hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-600 dark:text-gray-400'}`}
            >
              {/* Drop Indicators */}
              {dragOverReqId === req.id && dragOverPos === 'before' && (
                <div className="absolute top-0 left-0 right-0 h-0.5 bg-blue-500 z-10" />
              )}
              {dragOverReqId === req.id && dragOverPos === 'after' && (
                <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-500 z-10" />
              )}

              <span className="truncate mr-2 flex items-center pointer-events-none">
                {loadingIds.has(req.id) ? (
                  <span className="animate-spin mr-2 text-blue-400">
                    <Settings size={10} />
                  </span>
                ) : (
                  <span className={`text-[9px] font-bold mr-2 w-8 inline-block ${
                    activeRequest.id === req.id ? 'text-white' :
                    req.method === 'GET' ? 'text-green-600 dark:text-green-400' : 
                    req.method === 'POST' ? 'text-yellow-600 dark:text-yellow-400' : 
                    req.method === 'PUT' ? 'text-blue-600 dark:text-blue-400' :
                    req.method === 'DELETE' ? 'text-red-600 dark:text-red-400' :
                    'text-gray-500 dark:text-gray-400'
                  }`}>{req.method}</span>
                )}
                <span className="truncate">{req.name}</span>
              </span>
              <div className="flex gap-1 opacity-0 group-hover/req:opacity-100 transition-opacity">
                <button onClick={(e) => { e.stopPropagation(); duplicateRequest(group.id, req); }} className={`${activeRequest.id === req.id ? 'text-blue-200 hover:text-white' : 'text-gray-400 hover:text-blue-500'}`}>
                  <Copy size={10} />
                </button>
                <button onClick={(e) => {
                  e.stopPropagation();
                  const updateRecursively = (items: ApiGroup[]): ApiGroup[] => {
                    return items.map(g => {
                      if (g.id === group.id) return { ...g, requests: g.requests.filter(r => r.id !== req.id) };
                      if (g.groups) return { ...g, groups: updateRecursively(g.groups) };
                      return g;
                    });
                  };
                  setGroups(updateRecursively(groups));
                }} className={`${activeRequest.id === req.id ? 'text-blue-200 hover:text-white' : 'text-gray-400 hover:text-red-500'}`}>
                  <Trash2 size={10} />
                </button>
              </div>
            </div>
          ))}
          
          {(!group.requests.length && !group.groups?.length) && (
            <div className="text-[10px] text-gray-400 dark:text-gray-600 italic ml-2">Empty</div>
          )}
        </div>
      )}
    </div>
  );
};

const ExportModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  serviceCode: string;
  setServiceCode: (val: string) => void;
  onExport: () => void;
  groups: ApiGroup[];
  selectedRequestIds: Set<string>;
  setSelectedRequestIds: React.Dispatch<React.SetStateAction<Set<string>>>;
}> = ({ isOpen, onClose, serviceCode, setServiceCode, onExport, groups, selectedRequestIds, setSelectedRequestIds }) => {
  if (!isOpen) return null;

  const toggleRequest = (id: string) => {
    setSelectedRequestIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleGroup = (group: ApiGroup) => {
    const getAllRequestIds = (g: ApiGroup): string[] => {
      let ids = g.requests.map(r => r.id);
      if (g.groups) {
        g.groups.forEach(sub => {
          ids = [...ids, ...getAllRequestIds(sub)];
        });
      }
      return ids;
    };

    const allIds = getAllRequestIds(group);
    const allSelected = allIds.every(id => selectedRequestIds.has(id));

    setSelectedRequestIds(prev => {
      const next = new Set(prev);
      if (allSelected) {
        allIds.forEach(id => next.delete(id));
      } else {
        allIds.forEach(id => next.add(id));
      }
      return next;
    });
  };

  const renderSelectionTree = (items: ApiGroup[], level = 0) => {
    return items.map(group => {
      const allIds = (function getAll(g: ApiGroup): string[] {
        let ids = g.requests.map(r => r.id);
        g.groups?.forEach(sub => ids = [...ids, ...getAll(sub)]);
        return ids;
      })(group);
      
      const selectedCount = allIds.filter(id => selectedRequestIds.has(id)).length;
      const isAllSelected = selectedCount === allIds.length && allIds.length > 0;
      const isIndeterminate = selectedCount > 0 && selectedCount < allIds.length;

      return (
        <div key={group.id} className="mb-1">
          <div 
            className="flex items-center gap-2 py-1 px-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded cursor-pointer group"
            style={{ paddingLeft: `${level * 16 + 8}px` }}
            onClick={() => toggleGroup(group)}
          >
            <input 
              type="checkbox" 
              checked={isAllSelected}
              ref={el => { if (el) el.indeterminate = isIndeterminate; }}
              onChange={() => {}} // Handled by onClick of parent
              className="custom-checkbox w-3.5 h-3.5"
            />
            <Folder size={14} className="text-gray-400" />
            <span className="text-xs font-medium truncate flex-1">{group.name}</span>
            <span className="text-[10px] text-gray-400">({selectedCount}/{allIds.length})</span>
          </div>
          {group.groups && renderSelectionTree(group.groups, level + 1)}
          {group.requests.map(req => (
            <div 
              key={req.id}
              className="flex items-center gap-2 py-1 px-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded cursor-pointer"
              style={{ paddingLeft: `${(level + 1) * 16 + 8}px` }}
              onClick={() => toggleRequest(req.id)}
            >
              <input 
                type="checkbox" 
                checked={selectedRequestIds.has(req.id)}
                onChange={() => {}}
                className="custom-checkbox w-3.5 h-3.5"
              />
              <span className={`text-[9px] font-bold w-8 ${
                req.method === 'GET' ? 'text-green-600' : 
                req.method === 'POST' ? 'text-yellow-600' : 
                req.method === 'PUT' ? 'text-blue-600' : 'text-gray-500'
              }`}>{req.method}</span>
              <span className="text-xs truncate flex-1">{req.name}</span>
            </div>
          ))}
        </div>
      );
    });
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[60] p-4">
      <div className="bg-white dark:bg-gray-900 w-full max-w-md rounded-lg shadow-xl flex flex-col max-h-[90vh]">
        <div className="p-6 border-b border-gray-100 dark:border-gray-800">
          <h2 className="text-lg font-bold mb-4 flex items-center gap-2">
            <Upload size={20} className="text-blue-500" />
            Export to custom IDL
          </h2>
          <div className="space-y-4">
            <div>
              <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase mb-2 block">ServiceCode</label>
              <input 
                autoFocus
                type="text"
                value={serviceCode}
                onChange={(e) => setServiceCode(e.target.value)}
                placeholder="e.g. las_ai_dev"
                className="w-full bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded px-3 py-2 outline-none focus:border-blue-500 text-sm"
              />
            </div>
          </div>
        </div>
        
        <div className="flex-1 overflow-y-auto p-4 bg-gray-50/50 dark:bg-gray-950/50">
          <div className="flex justify-between items-center mb-2 px-2">
            <label className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase">Select APIs to Export</label>
            <div className="flex gap-2">
              <button 
                onClick={() => {
                  const allIds: string[] = [];
                  const collect = (gs: ApiGroup[]) => gs.forEach(g => {
                    g.requests.forEach(r => allIds.push(r.id));
                    if (g.groups) collect(g.groups);
                  });
                  collect(groups);
                  setSelectedRequestIds(new Set(allIds));
                }}
                className="text-[10px] text-blue-500 hover:underline"
              >
                Select All
              </button>
              <button 
                onClick={() => setSelectedRequestIds(new Set())}
                className="text-[10px] text-gray-500 hover:underline"
              >
                Deselect All
              </button>
            </div>
          </div>
          <div className="border border-gray-200 dark:border-gray-700 rounded bg-white dark:bg-gray-900 p-2 min-h-[200px]">
            {renderSelectionTree(groups)}
          </div>
        </div>

        <div className="p-6 border-t border-gray-100 dark:border-gray-800 flex flex-col gap-3">
          <div className="flex justify-between items-center">
            <span className="text-xs text-gray-500">{selectedRequestIds.size} API(s) selected</span>
            <div className="flex gap-3">
              <button 
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded"
              >
                Cancel
              </button>
              <button 
                onClick={onExport}
                disabled={selectedRequestIds.size === 0}
                className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Export JSON
              </button>
            </div>
          </div>
          <p className="text-[10px] text-gray-400 italic">Your ServiceCode will be remembered for future exports.</p>
        </div>
      </div>
    </div>
  );
};

const ConfirmDeleteModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
}> = ({ isOpen, onClose, onConfirm, title, message }) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[60] p-4">
      <div className="bg-white dark:bg-gray-900 w-full max-w-sm rounded-lg shadow-xl p-6">
        <h2 className="text-lg font-bold mb-2">{title}</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">{message}</p>
        <div className="flex justify-end gap-3">
          <button 
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded"
          >
            Cancel
          </button>
          <button 
            onClick={() => { onConfirm(); onClose(); }}
            className="px-4 py-2 text-sm font-medium bg-red-600 hover:bg-red-700 text-white rounded"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
};

export default App;
