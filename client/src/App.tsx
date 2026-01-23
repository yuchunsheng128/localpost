import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow, PhysicalSize } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { Send, Plus, Folder, Trash2, Check, FolderPlus, Sun, Moon, Upload, Settings, X, Globe, Copy, Terminal, ChevronRight, ChevronDown, Clock, Download } from 'lucide-react';

interface ApiParameter {
  name: string;
  type: string;
  mappedType: number;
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
  const [_jsonError, _setJsonError] = useState<string | null>(null);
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
  const [isHeadersExpanded, _setIsHeadersExpanded] = useState(() => {
    return localStorage.getItem('is-headers-expanded') !== 'false';
  });
  const [isHeadersBulkMode, setIsHeadersBulkMode] = useState(false);
  const [headersBulkText, setHeadersBulkText] = useState('');
  const [selectedHeaderIndices, setSelectedHeaderIndices] = useState<Set<number>>(new Set());
  const [lastSelectedHeaderIndex, setLastSelectedHeaderIndex] = useState<number | null>(null);
  const [isBodyExpanded, _setIsBodyExpanded] = useState(() => {
    return localStorage.getItem('is-body-expanded') !== 'false';
  });
  const [isResponseExpanded, _setIsResponseExpanded] = useState(() => {
    return localStorage.getItem('is-response-expanded') !== 'false';
  });
  const [_isRouteExpanded, _setIsRouteExpanded] = useState(false);
  const [tabContextMenu, setTabContextMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    tab: ApiRequest | null;
  }>({ visible: false, x: 0, y: 0, tab: null });
  const [isImportMenuOpen, setIsImportMenuOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [selectedExportRequestIds, setSelectedExportRequestIds] = useState<Set<string>>(new Set());
  const [serviceCode, setServiceCode] = useState(() => {
    return localStorage.getItem('service-code') || '';
  });
  const [_selectedImportType, setSelectedImportType] = useState<'postman' | 'swagger' | null>(null);
  const [recentSwaggerPaths, setRecentSwaggerPaths] = useState<string[]>(() => {
    const saved = localStorage.getItem('recent-swagger-paths');
    return saved ? JSON.parse(saved) : [];
  });

  const [activeRequestSubTab, setActiveRequestSubTab] = useState<'Headers' | 'Body' | 'Params' | 'gRPC'>('Headers');
  const [activeResponseSubTab, setActiveResponseSubTab] = useState<'Body' | 'Headers'>('Body');

  useEffect(() => {
    if (activeRequest.method === 'gRPC') setActiveRequestSubTab('gRPC');
    else if (activeRequestSubTab === 'gRPC') setActiveRequestSubTab('Headers');
  }, [activeRequest.method]);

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

  const closeOtherTabs = (id: string) => {
    const targetTab = tabs.find(t => t.id === id);
    if (targetTab) {
      setTabs([targetTab]);
      setActiveTabId(id);
      setActiveRequest(targetTab);
    }
  };

  const handleTabContextMenu = (e: React.MouseEvent, tab: ApiRequest) => {
    e.preventDefault();
    setTabContextMenu({
      visible: true,
      x: e.clientX,
      y: e.clientY,
      tab
    });
  };

  useEffect(() => {
    const handleClick = () => {
      if (tabContextMenu.visible) setTabContextMenu({ ...tabContextMenu, visible: false });
    };
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [tabContextMenu.visible]);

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
  }, [activeTabId, tabs]);

  useEffect(() => {
    localStorage.setItem('last-active-request-id', activeRequest.id);
    localStorage.setItem('last-selected-group-id', selectedGroupId);
    if (activeTabId === activeRequest.id) {
      setTabs(prev => prev.map(t => t.id === activeRequest.id ? { ...activeRequest } : t));
    }
  }, [activeRequest, selectedGroupId, activeTabId]);

  useEffect(() => {
    const handleWindowState = async () => {
      // @ts-ignore
      if (window.__TAURI_INTERNALS__) {
        const win = getCurrentWindow();
        const savedSize = localStorage.getItem('window-size');
        if (savedSize) {
          try {
            const { width, height } = JSON.parse(savedSize);
            await win.setSize(new PhysicalSize(width, height));
          } catch (e) {}
        }
        const saveSize = async () => {
          try {
            const size = await win.innerSize();
            localStorage.setItem('window-size', JSON.stringify({ width: size.width, height: size.height }));
          } catch (e) {}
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
    const timer = setTimeout(() => {
      if (!activeRequest.id || !selectedGroupId) return;
      setGroups(prevGroups => {
        const updateRecursively = (items: ApiGroup[]): ApiGroup[] => {
          return items.map(group => {
            if (group.id === selectedGroupId) {
              const reqIndex = group.requests.findIndex(r => r.id === activeRequest.id);
              if (reqIndex !== -1) {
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
              if (updatedSubGroups !== group.groups) return { ...group, groups: updatedSubGroups };
            }
            return group;
          });
        };
        return updateRecursively(prevGroups);
      });
    }, 500);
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
      for (let i = start; i <= end; i++) next.add(i);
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
      currentHeaders.splice(index + 1, 0, ...newHeadersFromText);
      setActiveRequest({ ...activeRequest, headers: currentHeaders });
    }
  };

  const handleGlobalHeadersCopy = (e: ClipboardEvent) => {
    const activeEl = document.activeElement;
    const isInput = activeEl?.tagName === 'INPUT' || activeEl?.tagName === 'TEXTAREA';
    if (selectedHeaderIndices.size > 0) {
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
    return () => window.removeEventListener('copy', handleGlobalHeadersCopy);
  }, [selectedHeaderIndices, activeRequest.headers]);

  const validateJson = (val: string) => {
    if (!val) {
      _setJsonError(null);
      return true;
    }
    try {
      JSON.parse(stripComments(val));
      _setJsonError(null);
      return true;
    } catch (e: any) {
      _setJsonError(e.message);
      return false;
    }
  };

  const handleSend = async () => {
    if (activeRequest.body && !validateJson(activeRequest.body)) return;
    const requestId = activeRequest.id;
    const startTime = performance.now();
    setLoadingIds(prev => new Set([...Array.from(prev), requestId]));
    setResponses(prev => ({ ...prev, [requestId]: null }));
    try {
      let resolvedUrl = resolveVariables(activeRequest.url);
      const resolvedBody = resolveVariables(stripComments(activeRequest.body));
      if (resolvedUrl && !resolvedUrl.startsWith('http://') && !resolvedUrl.startsWith('https://')) {
        resolvedUrl = 'http://' + resolvedUrl;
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
          responseData = { status: 200, statusText: 'OK (gRPC)', headers: {}, data: res, isStreaming: true, duration: performance.now() - startTime };
        } else {
          responseData = await invoke('proxy_request', {
            req: { id: requestId, method: activeRequest.method, url: resolvedUrl, headers: headersObj, data: resolvedBody ? JSON.parse(resolvedBody) : null }
          });
          responseData.duration = performance.now() - startTime;
        }
      } else {
        const res = await axios.post('http://localhost:3001/api/proxy', { method: activeRequest.method, url: resolvedUrl, headers: headersObj, data: resolvedBody ? JSON.parse(resolvedBody) : undefined });
        responseData = res.data;
        responseData.duration = performance.now() - startTime;
      }
      setResponses(prev => ({ ...prev, [requestId]: responseData }));
    } catch (err: any) {
      const endTime = performance.now();
      let errorMsg = err.message || String(err);
      setResponses(prev => ({ ...prev, [requestId]: { status: 500, statusText: 'Error', data: errorMsg, duration: endTime - startTime } }));
    } finally {
      setLoadingIds(prev => {
        const next = new Set(prev);
        next.delete(requestId);
        return next;
      });
    }
  };

  const saveRequest = () => {
    setGroups(prev => {
      const updateGroupsRecursively = (items: ApiGroup[]): ApiGroup[] => {
        return items.map(group => {
          let updatedRequests = group.requests.filter(r => r.id !== activeRequest.id);
          if (group.id === selectedGroupId) updatedRequests.push({ ...activeRequest });
          return {
            ...group,
            requests: updatedRequests,
            groups: group.groups ? updateGroupsRecursively(group.groups) : undefined
          };
        });
      };
      return updateGroupsRecursively(prev);
    });
  };

  const addGroup = (parentId: string | null = null) => {
    setNewGroupName('');
    setParentGroupId(parentId);
    setIsAddingGroup(true);
  };

  const addRequest = (groupId: string) => {
    const newReq: ApiRequest = { id: Date.now().toString(), name: 'New Request', method: 'GET', url: '', headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }], body: '' };
    setGroups(prev => {
      const updateRecursively = (items: ApiGroup[]): ApiGroup[] => {
        return items.map(group => {
          if (group.id === groupId) return { ...group, requests: [...group.requests, newReq] };
          if (group.groups) return { ...group, groups: updateRecursively(group.groups) };
          return group;
        });
      };
      return updateRecursively(prev);
    });
    setActiveRequest(newReq);
    setSelectedGroupId(groupId);
    setExpandedGroups(prev => new Set(prev).add(groupId));
  };

  const handleAddGroup = () => {
    if (newGroupName.trim()) {
      const newGroup: ApiGroup = { id: Date.now().toString(), name: newGroupName.trim(), requests: [] };
      setGroups(prev => {
        if (parentGroupId) {
          const updateGroupsRecursively = (items: ApiGroup[]): ApiGroup[] => {
            return items.map(group => {
              if (group.id === parentGroupId) return { ...group, groups: [...(group.groups || []), newGroup] };
              if (group.groups) return { ...group, groups: updateGroupsRecursively(group.groups) };
              return group;
            });
          };
          return updateGroupsRecursively(prev);
        } else {
          return [...prev, newGroup];
        }
      });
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
      setGroups(prev => {
        const deleteRecursively = (items: ApiGroup[]): ApiGroup[] => {
          return items
            .filter(group => group.id !== deleteConfirm.id)
            .map(group => ({ ...group, groups: group.groups ? deleteRecursively(group.groups) : undefined }));
        };
        return deleteRecursively(prev);
      });
    } else if (deleteConfirm.type === 'env') {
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
    return { top: rect.top + top - element.scrollTop, left: rect.left + left - element.scrollLeft };
  };

  const checkAutocomplete = (text: string, cursor: number, target: 'url' | 'body' | { type: 'header', index: number, field: 'key' | 'value' }) => {
    const before = text.substring(0, cursor);
    const variableMatch = before.match(/\{\{([^{}]*)$/);
    const activeEl = document.activeElement as HTMLTextAreaElement | HTMLInputElement;
    const coords = activeEl ? getCaretCoordinates(activeEl, cursor) : { top: 0, left: 0 };
    if (variableMatch) {
      setAutocomplete(prev => ({ ...prev, visible: true, filter: variableMatch[1], target, index: 0, x: coords.left, y: coords.top + 20 }));
    } else if (typeof target === 'object' && target.type === 'header' && target.field === 'key' && text.length > 0) {
      setAutocomplete(prev => ({ ...prev, visible: true, filter: text, target, index: 0, x: coords.left, y: coords.top + 20 }));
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
      return activeEnv.variables.filter(v => v.key && v.key.toLowerCase().includes(autocomplete.filter.toLowerCase())).map(v => v.key);
    } else if (typeof autocomplete.target === 'object' && autocomplete.target.type === 'header' && autocomplete.target.field === 'key') {
      return STANDARD_HEADERS.filter(h => h.toLowerCase().includes(autocomplete.filter.toLowerCase())).slice(0, 10);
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
        setActiveRequest(prev => ({ ...prev, url: updateText(prev.url, (document.activeElement as any).selectionStart) }));
      } else if (target === 'body') {
        setActiveRequest(prev => ({ ...prev, body: updateText(prev.body, (document.activeElement as any).selectionStart) }));
      } else if (typeof target === 'object' && target.type === 'header') {
        const newHeaders = [...activeRequest.headers];
        const h = newHeaders[target.index];
        const text = h[target.field] || '';
        const lastBraces = text.lastIndexOf('{{');
        if (lastBraces !== -1) {
          newHeaders[target.index] = { ...h, [target.field]: text.substring(0, lastBraces) + '{{' + insertText };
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
    const newRequest = { ...request, id: Date.now().toString() + Math.random().toString(36).substr(2, 5), name: `${request.name} (Copy)` };
    setGroups(prev => {
      const updateRecursively = (items: ApiGroup[]): ApiGroup[] => {
        return items.map(group => {
          if (group.id === groupId) return { ...group, requests: [...group.requests, newRequest] };
          if (group.groups) return { ...group, groups: updateRecursively(group.groups) };
          return group;
        });
      };
      return updateRecursively(prev);
    });
    setActiveRequest(newRequest);
    setSelectedGroupId(groupId);
  };

  const moveRequest = (requestId: string, targetGroupId: string, targetIndex?: number) => {
    setGroups(prevGroups => {
      let movedRequest: ApiRequest | null = null;
      let originalGroupId: string | null = null;
      let originalIndex: number | null = null;
      
      const findAndRemove = (items: ApiGroup[]): ApiGroup[] => {
        return items.map(group => {
          const idx = group.requests.findIndex(r => r.id === requestId);
          if (idx !== -1) {
            movedRequest = { ...group.requests[idx] };
            originalGroupId = group.id;
            originalIndex = idx;
            return { ...group, requests: group.requests.filter(r => r.id !== requestId) };
          }
          if (group.groups) return { ...group, groups: findAndRemove(group.groups) };
          return group;
        });
      };
      
      const nextGroups = findAndRemove(prevGroups);
      if (!movedRequest) return prevGroups;
      
      let finalTargetIndex = targetIndex;
      if (originalGroupId === targetGroupId && originalIndex !== null && finalTargetIndex !== undefined) {
        if (originalIndex < finalTargetIndex) finalTargetIndex--;
      }
      
      const insertIntoTarget = (items: ApiGroup[]): ApiGroup[] => {
        return items.map(group => {
          if (group.id === targetGroupId) {
            const newRequests = [...group.requests];
            const idx = finalTargetIndex === undefined ? newRequests.length : Math.max(0, Math.min(finalTargetIndex, newRequests.length));
            newRequests.splice(idx, 0, movedRequest!);
            return { ...group, requests: newRequests };
          }
          if (group.groups) return { ...group, groups: insertIntoTarget(group.groups) };
          return group;
        });
      };
      
      return insertIntoTarget(nextGroups);
    });
    setSelectedGroupId(targetGroupId);
  };

  const copyAsCurl = () => {
    const resolvedUrl = resolveVariables(activeRequest.url);
    const resolvedBody = resolveVariables(activeRequest.body);
    let curl = `curl -X ${activeRequest.method} "${resolvedUrl}"`;
    activeRequest.headers.forEach(h => { if (h.key) curl += ` \\\n  -H "${resolveVariables(h.key)}: ${resolveVariables(h.value)}"`; });
    if (resolvedBody && activeRequest.method !== 'GET') curl += ` \\\n  -d '${resolvedBody.replace(/'/g, "'\\''")}'`;
    navigator.clipboard.writeText(curl);
    alert('cURL command copied to clipboard!');
  };

  const copyAsGrpcurl = () => {
    const resolvedUrl = resolveVariables(activeRequest.url);
    const resolvedBody = resolveVariables(stripComments(activeRequest.body));
    const addr = resolvedUrl.replace(/^https?:\/\//, '');
    const isPlaintext = !resolvedUrl.startsWith('https://');
    let cmd = `grpcurl ${isPlaintext ? '-plaintext ' : ''}`;
    if (activeRequest.protoPath) {
      const parts = activeRequest.protoPath.split('/');
      const file = parts.pop();
      cmd += `-import-path "${parts.join('/') || '.'}" -proto "${file}" `;
    }
    if (resolvedBody) cmd += `-d '${resolvedBody.replace(/'/g, "'\\''")}' `;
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
        const refName = schema.$ref.split('/').pop();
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
          name: key, type: pResolved?.type || 'object', mappedType: mapIdlType(pResolved?.type, pResolved?.format),
          description: pResolved?.description || '', required: resolved.required?.includes(key) || false, isArray: pResolved?.type === 'array',
          ref: propSchema.$ref ? propSchema.$ref.split('/').pop() : (pResolved?.items?.$ref ? pResolved.items.$ref.split('/').pop() : ''),
          example: pResolved?.example || '', properties: pResolved?.type === 'object' ? parseParameters(pResolved, depth + 1) : (pResolved?.type === 'array' ? parseParameters(pResolved.items, depth + 1) : [])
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
        Object.entries(resolved.properties || {}).forEach(([key, propSchema]: [string, any]) => { obj[key] = generateExampleFromSchema(propSchema, depth + 1); });
        return obj;
      }
      if (resolved.type === 'array') return [generateExampleFromSchema(resolved.items, depth + 1)];
      if (resolved.type === 'string') return resolved.format === 'date-time' ? new Date().toISOString() : 'string';
      if (resolved.type === 'number' || resolved.type === 'integer') return 0;
      if (resolved.type === 'boolean') return true;
      return null;
    };
    let baseUrl = '';
    if (content.servers?.[0]) baseUrl = content.servers[0].url;
    else if (content.host) baseUrl = `${content.schemes?.[0] || 'http'}://${content.host}${content.basePath || ''}`;
    try {
      Object.entries(paths).forEach(([path, methods]: [string, any]) => {
        Object.entries(methods).forEach(([method, detail]: [string, any]) => {
          const upperMethod = method.toUpperCase();
          if (['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(upperMethod)) {
            const apiVersion = detail['x-version'] || detail.version || globalVersion;
            if (detectedVersion === null) detectedVersion = apiVersion;
            else if (detectedVersion !== apiVersion) throw new Error(`Version mismatch: "${detectedVersion}" vs "${apiVersion}" at ${upperMethod} ${path}`);
            let body = '';
            let requestParams: ApiParameter[] = [];
            if (detail.requestBody) {
              const jsonContent = detail.requestBody.content?.['application/json'];
              if (jsonContent) {
                requestParams = parseParameters(jsonContent.schema);
                const example = jsonContent.example || (jsonContent.examples ? Object.values(jsonContent.examples)[0] : null);
                body = example ? JSON.stringify(example, null, 2) : (jsonContent.schema ? JSON.stringify(generateExampleFromSchema(jsonContent.schema), null, 2) : '{}');
              }
            } else if (detail.parameters) {
              const bp = detail.parameters.find((p: any) => p.in === 'body');
              if (bp) {
                requestParams = parseParameters(bp.schema);
                body = (bp.schema?.example || bp.example) ? JSON.stringify(bp.schema?.example || bp.example, null, 2) : (bp.schema ? JSON.stringify(generateExampleFromSchema(bp.schema), null, 2) : '{}');
              }
            }
            let responseParams: ApiParameter[] = [];
            const sr = detail.responses?.['200'] || detail.responses?.['201'] || detail.responses?.default;
            if (sr) {
              const rs = sr.schema || sr.content?.['application/json']?.schema;
              if (rs) responseParams = parseParameters(rs);
            }
            const fullUrl = (baseUrl + path).replace(/\/+/g, '/').replace('http:/', 'http://').replace('https:/', 'https://');
            let host = ''; try { host = new URL(fullUrl).hostname; } catch {}
            const req: ApiRequest = {
              id: Math.random().toString(36).substr(2, 9), name: detail.summary || detail.operationId || `${upperMethod} ${path}`,
              method: upperMethod, url: fullUrl, headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }], body,
              description: detail.description || '', version: apiVersion, action: detail.operationId || detail.summary || `${upperMethod}_${path.replace(/\//g, '_')}`,
              requestParameters: requestParams, responseParameters: responseParams, groupName: detail.tags?.[0] || 'Default',
              routes: [{ region: "cn-beijing", backendType: "http", backendValue: host, path: path }]
            };
            if (detail.tags?.[0]) { if (!groupMap[detail.tags[0]]) groupMap[detail.tags[0]] = []; groupMap[detail.tags[0]].push(req); }
            else ungroupedRequests.push(req);
          }
        });
      });
    } catch (err: any) { alert(`Import failed: ${err.message}`); return; }
    const subGroups: ApiGroup[] = Object.entries(groupMap).map(([tagName, requests]) => ({ id: Math.random().toString(36).substr(2, 9), name: tagName, requests, groups: [] }));
    const newGroup: ApiGroup = { id: Date.now().toString(), name: content.info?.title || (filePath ? filePath.split('/').pop() : 'Swagger Import'), requests: ungroupedRequests, groups: subGroups };
    setGroups(prev => [...prev, newGroup]); setSelectedGroupId(newGroup.id);
    if (filePath) setRecentSwaggerPaths(prev => [filePath, ...prev.filter(p => p !== filePath)].slice(0, 5));
    alert(`Successfully imported "${newGroup.name}"`);
  };

  const handleSwaggerImport = async (path?: string) => {
    try {
      let targetPath = path;
      // @ts-ignore
      if (!targetPath && window.__TAURI_INTERNALS__) {
        const selected = await open({ filters: [{ name: 'Swagger JSON', extensions: ['json'] }] });
        if (selected && typeof selected === 'string') targetPath = selected;
      }
      if (targetPath) {
        const contentStr = await readTextFile(targetPath);
        const content = JSON.parse(contentStr);
        if (content.swagger || content.openapi) processSwaggerContent(content, targetPath);
        else alert('Invalid Swagger/OpenAPI JSON.');
      }
    } catch (err) { alert('Failed to import Swagger file.'); }
  };

  const mapParametersToExport = (params: ApiParameter[]): any[] => {
    return params.map((p, index) => ({
      Name: p.name, Type: p.mappedType, ParameterType: { $ref: p.ref || "" }, Example: typeof p.example === 'object' ? JSON.stringify(p.example) : String(p.example || ""),
      Description: p.description, IsRequired: p.required ? 1 : 0, DefaultValue: "", IsArray: p.isArray ? 1 : 0, SortNumber: index + 1,
      IsTrailCollect: 1, OpenStatus: 1, SplitType: 0, Location: 0, LocationMulti: "2"
    }));
  };

  const handleExport = async () => {
    if (!serviceCode) { alert('Please enter ServiceCode'); return; }
    const exportData = {
      TemplateVersion: "1.0.0", ServiceCode: serviceCode, Version: activeRequest.version || "2025-01-01",
      ApiList: groups.flatMap(group => {
        const allReqs: ApiRequest[] = [];
        const collect = (g: ApiGroup) => { allReqs.push(...g.requests.filter(r => selectedExportRequestIds.has(r.id))); g.groups?.forEach(collect); };
        collect(group);
        return allReqs.map(req => ({
          Action: req.action || req.name, NameCn: req.name, OperationType: 5, Description: req.description || "", Timeout: 30000,
          DemoGroup: [{ Name: "", Description: "", Request: `${req.method} ${req.url}\n\n${req.body}`, Response: "" }],
          IsAuth: 1, ApiGroup: { $ref: req.groupName || group.name },
          Route: (req.routes || [{ region: "cn-beijing", backendType: "http", backendValue: "", path: "" }]).map(r => ({ Region: r.region, BackendType: r.backendType, BackendValue: r.backendValue, Path: r.path, ZtiState: 0, SubConditionRoutes: [], IsConditionRoute: false, ConditionRoutes: [] })),
          RequestParameters: mapParametersToExport(req.requestParameters || []), ResponseParameters: mapParametersToExport(req.responseParameters || [])
        }));
      })
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `${serviceCode}_export_${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url); setIsExportModalOpen(false);
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const content = JSON.parse(event.target?.result as string);
        if (content.info && content.item) {
          const parseItems = (items: any[]): { requests: ApiRequest[], groups: ApiGroup[] } => {
            const rs: ApiRequest[] = []; const gs: ApiGroup[] = [];
            items.forEach(item => {
              if (item.request) rs.push({ id: Math.random().toString(36).substr(2, 9), name: item.name || 'Request', method: item.request.method || 'GET', url: typeof item.request.url === 'string' ? item.request.url : item.request.url?.raw || '', headers: (item.request.header || []).map((h: any) => ({ key: h.key || '', value: h.value || '', enabled: true })), body: item.request.body?.raw || '' });
              else if (item.item) { const res = parseItems(item.item); gs.push({ id: Math.random().toString(36).substr(2, 9), name: item.name || 'Folder', requests: res.requests, groups: res.groups }); }
            });
            return { requests: rs, groups: gs };
          };
          const res = parseItems(content.item); const ng: ApiGroup = { id: Date.now().toString(), name: content.info.name || 'Collection', requests: res.requests, groups: res.groups };
          setGroups([...groups, ng]); setSelectedGroupId(ng.id);
        } else if (content.swagger || content.openapi) processSwaggerContent(content);
      } catch (err) { alert('Failed to parse JSON file.'); }
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const _handlePickProtoFile = async () => {
    try {
      const s = await open({ filters: [{ name: 'Protocol Buffer', extensions: ['proto'] }] });
      if (s && typeof s === 'string') { const c = await readTextFile(s); setActiveRequest({ ...activeRequest, proto: c, protoPath: s }); }
    } catch (err) {}
  };

  const handleOpenLogs = async () => {
    // @ts-ignore
    if (window.__TAURI_INTERNALS__) {
      try { await invoke('open_logs'); } catch (err: any) {
        const msg = typeof err === 'string' ? err : JSON.stringify(err);
        if (window.confirm(`Failed to open log directory automatically.\n\nError: ${msg}\n\nWould you like to copy the path?`)) {
          const match = msg.match(/Path: (.*)$/); navigator.clipboard.writeText(match ? match[1] : 'Check app logs'); alert('Path copied!');
        }
      }
    } else alert('Desktop version only.');
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, _target: any) => {
    if (autocomplete.visible) {
      const s = getSuggestions();
      if (e.key === 'ArrowDown') { e.preventDefault(); setAutocomplete(prev => ({ ...prev, index: (prev.index + 1) % (s.length || 1) })); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setAutocomplete(prev => ({ ...prev, index: (prev.index - 1 + (s.length || 1)) % (s.length || 1) })); }
      else if (e.key === 'Enter' || e.key === 'Tab') { if (s.length > 0) { e.preventDefault(); applySuggestion(s[autocomplete.index]); } }
      else if (e.key === 'Escape') setAutocomplete(prev => ({ ...prev, visible: false }));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const t = e.target as HTMLTextAreaElement; const { selectionStart: ss, selectionEnd: se, value: v } = t;
    if (autocomplete.visible) { handleInputKeyDown(e, 'body'); if (e.defaultPrevented) return; }
    if ((e.metaKey || e.ctrlKey) && e.key === '/') {
      e.preventDefault(); const lines = v.split('\n'); const sl: number[] = []; let cp = 0;
      for (let i = 0; i < lines.length; i++) { const ls = cp; const le = cp + lines[i].length; if ((ss >= ls && ss <= le) || (se >= ls && se <= le) || (ls >= ss && le <= se)) sl.push(i); cp = le + 1; }
      const ac = sl.every(idx => lines[idx].trim().startsWith('//')); let so = 0; let eo = 0;
      const nl = [...lines]; sl.forEach((idx, i) => { const line = lines[idx]; if (ac) nl[idx] = line.replace(/(\s*)\/\/ ?/, '$1'); else nl[idx] = line.replace(/^(\s*)/, '$1// '); const d = nl[idx].length - line.length; if (i === 0) so = d; eo += d; });
      setActiveRequest({ ...activeRequest, body: nl.join('\n') }); setTimeout(() => { t.selectionStart = Math.max(0, ss + so); t.selectionEnd = Math.max(0, se + eo); }, 0);
      return;
    }
    if (e.key === 'Tab') { e.preventDefault(); setActiveRequest({ ...activeRequest, body: v.substring(0, ss) + '  ' + v.substring(se) }); setTimeout(() => { t.selectionStart = t.selectionEnd = ss + 2; }, 0); }
    const pairs: Record<string, string> = { '{': '}', '[': ']', '"': '"', "'": "'" };
    if (pairs[e.key]) { e.preventDefault(); setActiveRequest({ ...activeRequest, body: v.substring(0, ss) + e.key + pairs[e.key] + v.substring(se) }); setTimeout(() => { t.selectionStart = t.selectionEnd = ss + 1; }, 0); }
  };

  const highlightJson = (code: string) => {
    if (!code) return ''; const esc = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return esc.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?|\/\/.*$)/gm, (m) => {
      let cls = 'text-blue-600 dark:text-blue-400';
      if (m.startsWith('//')) cls = 'text-gray-400 dark:text-gray-500 italic';
      else if (m.startsWith('"')) cls = m.endsWith(':') ? 'text-purple-600 dark:text-purple-400 font-bold' : 'text-green-600 dark:text-green-400';
      else if (/true|false/.test(m)) cls = 'text-orange-600 dark:text-orange-400';
      else if (m === 'null') cls = 'text-gray-500';
      return `<span class="${cls}">${m}</span>`;
    });
  };

  const preRef = useRef<HTMLPreElement>(null);
  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => { if (preRef.current) { preRef.current.scrollTop = e.currentTarget.scrollTop; preRef.current.scrollLeft = e.currentTarget.scrollLeft; } };

  const renderGroupOptions = (items: ApiGroup[], level = 0): React.ReactNode[] => {
    return items.flatMap(g => [<option key={g.id} value={g.id}>{'\u00A0'.repeat(level * 3)}{level > 0 ? '↳ ' : ''}{g.name}</option>, ...(g.groups ? renderGroupOptions(g.groups, level + 1) : [])]);
  };

  return (
    <div className={`flex h-screen ${theme === 'dark' ? 'dark' : ''} bg-[var(--color-postman-bg-light)] dark:bg-[var(--color-postman-bg-dark)] text-[var(--color-postman-text-light)] dark:text-[var(--color-postman-text-dark)] font-sans overflow-hidden ${isResizing ? 'cursor-col-resize select-none' : ''}`}>
      {/* Sidebar */}
      <div style={{ width: sidebarWidth }} className="bg-[var(--color-postman-sidebar-light)] dark:bg-[var(--color-postman-sidebar-dark)] border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] flex flex-col shrink-0 relative pt-10">
        <div onMouseDown={() => setIsResizing(true)} className={`absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-postman-blue/30 transition-colors z-20 ${isResizing ? 'bg-postman-blue/30' : ''}`} style={{ marginRight: '-0.5px' }} />
        
        <div className="flex items-center justify-between px-4 mb-4 select-none">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 bg-postman-orange rounded flex items-center justify-center text-white font-black text-xs">LP</div>
            <span className="text-xs font-bold uppercase tracking-tight opacity-70">Collections</span>
          </div>
          <div className="flex gap-1">
            <button onClick={() => addGroup()} className="p-1.5 hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] rounded transition-colors" title="New Collection"><FolderPlus size={14} /></button>
            <button onClick={() => openTab({ id: Date.now().toString(), name: 'New Request', method: 'GET', url: '', headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }], body: '' })} className="p-1.5 hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] rounded transition-colors" title="New Request"><Plus size={14} /></button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto custom-scrollbar px-2">
          <div className="mb-4">
            <div className="flex items-center justify-between mb-1 px-2">
              <span className="text-[10px] font-bold uppercase opacity-40 flex items-center gap-1"><Globe size={10} /> Environment</span>
              <button onClick={() => setIsEnvModalOpen(true)} className="opacity-40 hover:opacity-100"><Settings size={12} /></button>
            </div>
            <select value={activeEnvId} onChange={(e) => setActiveEnvId(e.target.value)} className="w-full bg-transparent hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] border border-transparent rounded px-2 py-1 text-xs outline-none cursor-pointer transition-colors appearance-none font-medium">
              {environments.map(env => <option key={env.id} value={env.id} className="bg-[var(--color-postman-bg-light)] dark:bg-[var(--color-postman-bg-dark)]">{env.name}</option>)}
            </select>
          </div>

          <div className="space-y-0.5">
            {groups.map(group => <GroupItem key={group.id} group={group} activeRequest={activeRequest} setActiveRequest={setActiveRequest} openTab={openTab} selectedGroupId={selectedGroupId} setSelectedGroupId={setSelectedGroupId} expandedGroups={expandedGroups} toggleGroup={toggleGroup} addGroup={addGroup} addRequest={addRequest} deleteGroup={deleteGroup} duplicateRequest={duplicateRequest} moveRequest={moveRequest} setGroups={setGroups} groups={groups} isAddingGroup={isAddingGroup} parentGroupId={parentGroupId} newGroupName={newGroupName} setNewGroupName={setNewGroupName} handleAddGroup={handleAddGroup} setIsAddingGroup={setIsAddingGroup} loadingIds={loadingIds} />)}
          </div>
        </div>

        <div className="mt-auto p-3 border-t border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] flex items-center justify-between">
          <div className="flex gap-1">
            <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} className="p-1.5 hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] rounded transition-colors">{theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}</button>
            <button onClick={handleOpenLogs} className="p-1.5 hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] rounded transition-colors"><Terminal size={14} /></button>
            <button onClick={() => setIsExportModalOpen(true)} className="p-1.5 hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] rounded transition-colors"><Upload size={14} /></button>
            <div className="relative">
              <button onClick={() => setIsImportMenuOpen(!isImportMenuOpen)} className={`p-1.5 hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] rounded transition-colors ${isImportMenuOpen ? 'bg-[var(--color-postman-hover-light)] dark:bg-[var(--color-postman-hover-dark)]' : ''}`}><Download size={14} /></button>
              {isImportMenuOpen && (
                <div className="absolute bottom-full mb-2 left-0 w-48 bg-[var(--color-postman-bg-light)] dark:bg-[var(--color-postman-bg-dark)] border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded shadow-xl py-1 z-50 overflow-hidden">
                  <button onClick={() => { setSelectedImportType('postman'); setIsImportMenuOpen(false); fileInputRef.current?.click(); }} className="w-full text-left px-3 py-2 text-xs hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] flex items-center gap-2">Postman Collection</button>
                  <button onClick={() => { setSelectedImportType('swagger'); setIsImportMenuOpen(false); if ((window as any).__TAURI_INTERNALS__) handleSwaggerImport(); else fileInputRef.current?.click(); }} className="w-full text-left px-3 py-2 text-xs hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] flex items-center gap-2">Swagger / OpenAPI</button>
                  {recentSwaggerPaths.length > 0 && <div className="px-3 py-1 text-[9px] font-bold opacity-30 uppercase border-t border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] mt-1">Recent</div>}
                  {recentSwaggerPaths.map(p => <button key={p} onClick={() => { setIsImportMenuOpen(false); handleSwaggerImport(p); }} className="w-full text-left px-3 py-1.5 text-[10px] hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] truncate flex items-center gap-2" title={p}><Clock size={10} className="shrink-0" />{p.split('/').pop()}</button>)}
                </div>
              )}
            </div>
          </div>
          <span className="text-[9px] font-bold opacity-20">v0.1.0</span>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Tab Bar */}
        <div className="flex items-center border-b border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] pt-10 h-[72px]" data-tauri-drag-region>
          <div className="flex items-center gap-0 h-full overflow-x-auto no-scrollbar px-2">
            {tabs.map((tab) => (
              <div key={tab.id} onClick={() => { setActiveTabId(tab.id); setActiveRequest(tab); const gid = findGroupIdByRequestId(tab.id, groups); if (gid) setSelectedGroupId(gid); }} onContextMenu={(e) => handleTabContextMenu(e, tab)} className={`flex items-center gap-2 px-3 h-full border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] cursor-pointer group transition-all text-[13px] whitespace-nowrap min-w-[120px] max-w-[200px] ${activeTabId === tab.id ? 'bg-[var(--color-postman-bg-light)] dark:bg-[var(--color-postman-bg-dark)] border-t-2 border-t-postman-orange' : 'bg-[var(--color-postman-sidebar-light)] dark:bg-[var(--color-postman-sidebar-dark)] opacity-70 hover:opacity-100'}`}>
                <span className={`text-[10px] font-bold w-7 ${tab.method === 'GET' ? 'text-green-500' : tab.method === 'POST' ? 'text-yellow-500' : tab.method === 'PUT' ? 'text-blue-500' : tab.method === 'DELETE' ? 'text-red-500' : 'text-gray-400'}`}>{tab.method}</span>
                <span className="truncate flex-1">{tab.name}</span>
                <button onClick={(e) => closeTab(tab.id, e)} className="p-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 opacity-0 group-hover:opacity-100 transition-opacity"><X size={10} /></button>
              </div>
            ))}
            <button onClick={() => openTab({ id: Date.now().toString(), name: 'New Request', method: 'GET', url: '', headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }], body: '' })} className="p-3 hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] transition-all h-full flex items-center border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]"><Plus size={16} /></button>
          </div>
        </div>

        {/* Request Area */}
        <div className="flex-1 overflow-y-auto custom-scrollbar">
          <div className="p-4 flex flex-col gap-4 border-b border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">
            <div className="flex items-center gap-2">
              <div className="flex-1 flex border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded-md overflow-hidden focus-within:ring-1 focus-within:ring-postman-blue transition-all">
                <select value={activeRequest.method} onChange={(e) => setActiveRequest({...activeRequest, method: e.target.value})} className={`bg-[var(--color-postman-sidebar-light)] dark:bg-[var(--color-postman-sidebar-dark)] border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] px-3 py-2 outline-none text-[12px] font-black cursor-pointer uppercase ${activeRequest.method === 'GET' ? 'text-green-600' : activeRequest.method === 'POST' ? 'text-yellow-600' : activeRequest.method === 'gRPC' ? 'text-blue-400' : 'text-blue-600'}`}>
                  <option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option><option>PATCH</option><option>gRPC</option>
                </select>
                <input type="text" placeholder="Enter request URL" value={activeRequest.url} onChange={(e) => { setActiveRequest({...activeRequest, url: e.target.value}); checkAutocomplete(e.target.value, e.target.selectionStart || 0, 'url'); }} onKeyDown={(e) => handleInputKeyDown(e, 'url')} className="flex-1 bg-transparent px-3 py-2 outline-none text-[13px] placeholder:opacity-30" />
              </div>
              <button onClick={handleSend} disabled={!activeRequest.url || loadingIds.has(activeRequest.id)} className="bg-postman-blue hover:bg-blue-600 px-6 py-2 rounded-md font-bold text-white text-xs disabled:opacity-50 transition-all flex items-center gap-2 h-[38px]">
                {loadingIds.has(activeRequest.id) ? (activeRequest.method === 'gRPC' ? 'Invoking...' : 'Sending...') : (activeRequest.method === 'gRPC' ? 'Invoke' : <><Send size={14} /> Send</>)}
              </button>
              <button onClick={saveRequest} className="border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] px-4 py-2 rounded-md font-bold text-xs transition-all h-[38px]">
                Save
              </button>
            </div>

            <div className="flex items-center gap-4">
              <input type="text" value={activeRequest.name} onChange={(e) => setActiveRequest({...activeRequest, name: e.target.value})} placeholder="Request Name" className="bg-transparent border-none outline-none text-sm font-bold opacity-80 w-1/2" />
              <div className="flex items-center gap-2 text-xs opacity-50 ml-auto">
                <span className="font-bold uppercase tracking-widest text-[9px]">Collection:</span>
                <select value={selectedGroupId} onChange={(e) => moveRequest(activeRequest.id, e.target.value)} className="bg-transparent outline-none cursor-pointer hover:underline">{renderGroupOptions(groups)}</select>
              </div>
            </div>
          </div>

          {/* Request Sub-Tabs */}
          <div className="flex flex-col flex-1 min-h-0">
            <div className="flex items-center border-b border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] px-4 overflow-x-auto no-scrollbar">
              {['Params', 'Headers', 'Body', ...(activeRequest.method === 'gRPC' ? ['gRPC'] : [])].map((tab) => (
                <button 
                  key={tab} 
                  onClick={() => setActiveRequestSubTab(tab as any)} 
                  className={`px-4 py-2.5 text-[12px] font-medium transition-all border-b-2 ${activeRequestSubTab === tab ? 'border-postman-orange text-postman-orange' : 'border-transparent opacity-60 hover:opacity-100'}`}
                >
                  {tab}
                  {tab === 'Headers' && <span className="ml-1 opacity-40">({activeRequest.headers.length})</span>}
                </button>
              ))}
            </div>

            <div className="p-4 flex-1">
              {activeRequestSubTab === 'Headers' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] font-bold uppercase opacity-40">Headers</span>
                    <button onClick={() => setIsHeadersBulkMode(!isHeadersBulkMode)} className="text-[11px] text-postman-blue hover:underline font-bold">{isHeadersBulkMode ? 'Table' : 'Bulk Edit'}</button>
                  </div>
                  {isHeadersBulkMode ? (
                    <textarea value={headersBulkText} onChange={(e) => { setHeadersBulkText(e.target.value); setActiveRequest({ ...activeRequest, headers: stringToHeaders(e.target.value) }); }} className="w-full h-64 bg-[var(--color-postman-bg-light)] dark:bg-[var(--color-postman-bg-dark)] border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded-sm p-3 text-xs font-mono outline-none focus:border-postman-blue" />
                  ) : (
                    <div className="border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded-sm overflow-hidden">
                      <div className="flex items-center bg-[var(--color-postman-sidebar-light)] dark:bg-[var(--color-postman-sidebar-dark)] border-b border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] text-[10px] font-bold uppercase opacity-40">
                        <div className="w-8 border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]" />
                        <div className="w-10 flex justify-center border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] py-1.5"><Check size={10} /></div>
                        <div className="flex-1 px-3 border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">Key</div>
                        <div className="flex-1 px-3 border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">Value</div>
                        <div className="w-10 px-3" />
                      </div>
                      {activeRequest.headers.map((h, i) => (
                        <div key={i} onClick={(e) => handleHeaderRowClick(e, i)} className={`flex items-center border-b border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] group transition-colors hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] ${selectedHeaderIndices.has(i) ? 'bg-postman-blue/5 dark:bg-postman-blue/10' : ''}`}>
                          <div className="w-8 py-2 text-[9px] opacity-30 text-center font-mono border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">{i + 1}</div>
                          <div className="w-10 flex justify-center border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] py-2">
                            <input type="checkbox" checked={h.enabled !== false} onChange={(e) => { const nh = [...activeRequest.headers]; nh[i].enabled = e.target.checked; setActiveRequest({...activeRequest, headers: nh}); }} className="custom-checkbox" />
                          </div>
                          <div className="flex-1 border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">
                            <input placeholder="Key" value={h.key} onPaste={(e) => handleHeaderPaste(e, i, 'key')} onChange={(e) => { const nh = [...activeRequest.headers]; nh[i].key = e.target.value; setActiveRequest({...activeRequest, headers: nh}); checkAutocomplete(e.target.value, e.target.selectionStart || 0, { type: 'header', index: i, field: 'key' }); }} className="w-full bg-transparent border-none outline-none text-xs px-3 py-2" />
                          </div>
                          <div className="flex-1 border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">
                            <input placeholder="Value" value={h.value} onPaste={(e) => handleHeaderPaste(e, i, 'value')} onChange={(e) => { const nh = [...activeRequest.headers]; nh[i].value = e.target.value; setActiveRequest({...activeRequest, headers: nh}); checkAutocomplete(e.target.value, e.target.selectionStart || 0, { type: 'header', index: i, field: 'value' }); }} className="w-full bg-transparent border-none outline-none text-xs px-3 py-2" />
                          </div>
                          <div className="w-10 px-3 flex justify-center opacity-0 group-hover:opacity-100">
                            <button onClick={(e) => { e.stopPropagation(); setActiveRequest({...activeRequest, headers: activeRequest.headers.filter((_, idx) => idx !== i)}); }} className="text-red-400 hover:text-red-600"><Trash2 size={12} /></button>
                          </div>
                        </div>
                      ))}
                      <div className="flex items-center text-[11px] opacity-40 hover:opacity-100 transition-opacity p-2 cursor-pointer" onClick={() => setActiveRequest({...activeRequest, headers: [...activeRequest.headers, {key: '', value: '', enabled: true}]})}>
                        <Plus size={12} className="mr-2 ml-10" /> <span>Add new row</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeRequestSubTab === 'Body' && (
                <div className="flex flex-col h-full min-h-[300px]">
                  <div className="flex items-center gap-4 mb-2 text-[11px] font-bold opacity-40">
                    <span>raw</span>
                    <span className="text-postman-blue">JSON</span>
                  </div>
                  <div className="flex-1 relative border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded-sm overflow-hidden bg-[var(--color-postman-bg-light)] dark:bg-[#1e1e1e]">
                    <textarea value={activeRequest.body} onChange={(e) => { setActiveRequest({...activeRequest, body: e.target.value}); validateJson(e.target.value); checkAutocomplete(e.target.value, e.target.selectionStart, 'body'); }} onKeyDown={handleKeyDown} onScroll={handleScroll} className="w-full h-full bg-transparent text-transparent caret-[var(--color-postman-text-light)] dark:caret-white p-4 font-mono text-[13px] outline-none resize-none relative z-10 whitespace-pre overflow-auto" spellCheck={false} placeholder='{ "key": "value" }' />
                    <pre ref={preRef} className="absolute top-0 left-0 w-full h-full p-4 font-mono text-[13px] pointer-events-none whitespace-pre overflow-hidden opacity-100" dangerouslySetInnerHTML={{ __html: highlightJson(activeRequest.body) }} />
                  </div>
                </div>
              )}

              {activeRequestSubTab === 'gRPC' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 gap-6">
                    <div>
                      <label className="text-[11px] font-bold uppercase opacity-40 mb-2 block">Service</label>
                      <select value={activeRequest.service} onChange={(e) => setActiveRequest({ ...activeRequest, service: e.target.value })} className="w-full bg-[var(--color-postman-bg-light)] dark:bg-[#252525] border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded-sm px-3 py-2 text-xs outline-none focus:border-postman-blue transition-all">
                        <option value="">Select Service</option>
                        {parsedServices.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold uppercase opacity-40 mb-2 block">Method</label>
                      <div className="flex gap-2">
                        <select value={activeRequest.grpcMethod} onChange={(e) => setActiveRequest({ ...activeRequest, grpcMethod: e.target.value })} className="flex-1 bg-[var(--color-postman-bg-light)] dark:bg-[#252525] border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded-sm px-3 py-2 text-xs outline-none focus:border-postman-blue transition-all">
                          <option value="">Select Method</option>
                          {parsedServices.find(s => s.name === activeRequest.service)?.methods.map(m => <option key={m} value={m}>{m}</option>)}
                        </select>
                        <button onClick={_handlePickProtoFile} className="p-2 border border-postman-blue text-postman-blue hover:bg-postman-blue hover:text-white rounded-sm transition-all" title="Load Proto File"><Upload size={14} /></button>
                      </div>
                    </div>
                  </div>
                  {activeRequest.protoPath && (
                    <div className="p-3 bg-blue-50 dark:bg-blue-900/10 rounded-sm border border-blue-100 dark:border-blue-900/20 flex items-center gap-2 text-xs">
                      <Terminal size={14} className="text-postman-blue" />
                      <span className="opacity-70 font-mono truncate">{activeRequest.protoPath}</span>
                    </div>
                  )}
                </div>
              )}

              {activeRequestSubTab === 'Params' && (
                <div className="flex flex-col items-center justify-center py-20 opacity-30 text-xs text-center">
                  <Terminal size={32} className="mb-4" />
                  <p>Query parameters found in the URL will appear here automatically.</p>
                </div>
              )}
            </div>
          </div>

          {/* Response Section */}
          <div className="border-t-4 border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">
            <div className="flex items-center justify-between px-4 py-3 bg-[var(--color-postman-sidebar-light)] dark:bg-[var(--color-postman-sidebar-dark)] border-b border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">
              <div className="flex items-center gap-6">
                <span className="text-[11px] font-bold uppercase opacity-40 tracking-widest">Response</span>
                {responses[activeRequest.id] && (
                  <div className="flex items-center gap-4 text-[11px]">
                    <div className="flex items-center gap-1.5">
                      <span className="opacity-40">Status:</span>
                      <span className={responses[activeRequest.id].status < 400 ? 'text-green-600 font-bold' : 'text-red-600 font-bold'}>
                        {responses[activeRequest.id].status} {responses[activeRequest.id].statusText}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="opacity-40">Time:</span>
                      <span className="text-green-600 font-bold">{Math.round(responses[activeRequest.id].duration)} ms</span>
                    </div>
                  </div>
                )}
              </div>
              <div className="flex gap-2">
                <button onClick={() => { setActiveResponseSubTab('Body'); }} className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all ${activeResponseSubTab === 'Body' ? 'bg-postman-blue/10 text-postman-blue' : 'hover:bg-gray-200 dark:hover:bg-gray-800 opacity-60'}`}>Body</button>
                <button onClick={() => { setActiveResponseSubTab('Headers'); }} className={`px-3 py-1 text-[11px] font-bold rounded-sm transition-all ${activeResponseSubTab === 'Headers' ? 'bg-postman-blue/10 text-postman-blue' : 'hover:bg-gray-200 dark:hover:bg-gray-800 opacity-60'}`}>Headers</button>
              </div>
            </div>

            <div className="p-4 min-h-[300px]">
              {!responses[activeRequest.id] ? (
                <div className="flex flex-col items-center justify-center py-20 text-gray-300 dark:text-gray-700">
                  <Terminal size={40} className="mb-4 opacity-10" />
                  <p className="text-[11px] uppercase tracking-widest font-bold opacity-30">Hit Send to get a response</p>
                </div>
              ) : (
                <div className="flex flex-col h-full">
                  {activeResponseSubTab === 'Body' && (
                    <div className="flex flex-col h-full">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-3 text-[10px] font-bold opacity-40">
                          <span className="text-postman-blue">Pretty</span>
                          <span>JSON</span>
                        </div>
                        <button onClick={() => { navigator.clipboard.writeText(JSON.stringify(responses[activeRequest.id].data, null, 2)); alert('Copied!'); }} className="text-[10px] font-bold text-postman-blue hover:underline uppercase flex items-center gap-1"><Copy size={10} /> Copy</button>
                      </div>
                      <div className="font-mono text-[13px] bg-[var(--color-postman-bg-light)] dark:bg-[#1e1e1e] p-4 border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded-sm overflow-auto custom-scrollbar max-h-[600px]">
                        {typeof responses[activeRequest.id].data === 'object' && responses[activeRequest.id].data !== null ? <JsonView data={responses[activeRequest.id].data} isStreaming={responses[activeRequest.id].isStreaming} /> : <div className="text-red-500">{String(responses[activeRequest.id].data)}</div>}
                      </div>
                    </div>
                  )}
                  {activeResponseSubTab === 'Headers' && (
                    <div className="space-y-1 border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded-sm overflow-hidden">
                      {Object.entries(responses[activeRequest.id].headers || {}).map(([key, val]) => (
                        <div key={key} className="flex border-b border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] last:border-0 text-xs">
                          <div className="w-1/3 bg-[var(--color-postman-sidebar-light)] dark:bg-[var(--color-postman-sidebar-dark)] p-2 font-bold opacity-70 border-r border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)]">{key}</div>
                          <div className="w-2/3 p-2 font-mono break-all">{val as string}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <EnvironmentModal isOpen={isEnvModalOpen} onClose={() => setIsEnvModalOpen(false)} environments={environments} setEnvironments={setEnvironments} setDeleteConfirm={setDeleteConfirm} />
      <ExportModal isOpen={isExportModalOpen} onClose={() => setIsExportModalOpen(false)} serviceCode={serviceCode} setServiceCode={setServiceCode} onExport={handleExport} groups={groups} selectedRequestIds={selectedExportRequestIds} setSelectedRequestIds={setSelectedExportRequestIds} />
      <ConfirmDeleteModal isOpen={!!deleteConfirm} onClose={() => setDeleteConfirm(null)} onConfirm={handleConfirmDelete} title={`Delete ${deleteConfirm?.type === 'group' ? 'Group' : 'Environment'}`} message={`Confirm deletion of ${deleteConfirm?.id}?`} />
      {autocomplete.visible && <AutocompleteDropdown suggestions={getSuggestions()} activeIndex={autocomplete.index} onSelect={applySuggestion} x={autocomplete.x} y={autocomplete.y} />}
      {tabContextMenu.visible && tabContextMenu.tab && (
        <div className="fixed z-[100] bg-[var(--color-postman-bg-light)] dark:bg-[var(--color-postman-bg-dark)] border border-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] rounded shadow-2xl py-1 min-w-[180px]" style={{ top: tabContextMenu.y, left: tabContextMenu.x }}>
          <button onClick={() => { duplicateTab(tabContextMenu.tab!); setTabContextMenu({ ...tabContextMenu, visible: false }); }} className="w-full text-left px-4 py-2 text-xs hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] flex items-center gap-2 transition-colors"><Copy size={12} className="opacity-40" /> Duplicate</button>
          <button onClick={() => { if (tabContextMenu.tab?.method === 'gRPC') copyAsGrpcurl(); else copyAsCurl(); setTabContextMenu({ ...tabContextMenu, visible: false }); }} className="w-full text-left px-4 py-2 text-xs hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] flex items-center gap-2 transition-colors"><Globe size={12} className="opacity-40" /> Copy as {tabContextMenu.tab?.method === 'gRPC' ? 'grpcurl' : 'cURL'}</button>
          <div className="h-px bg-[var(--color-postman-border-light)] dark:border-[var(--color-postman-border-dark)] my-1" />
          <button onClick={() => { closeTab(tabContextMenu.tab!.id); setTabContextMenu({ ...tabContextMenu, visible: false }); }} className="w-full text-left px-4 py-2 text-xs hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] flex items-center gap-2 transition-colors"><X size={12} className="opacity-40" /> Close</button>
          <button onClick={() => { closeOtherTabs(tabContextMenu.tab!.id); setTabContextMenu({ ...tabContextMenu, visible: false }); }} className="w-full text-left px-4 py-2 text-xs hover:bg-[var(--color-postman-hover-light)] dark:hover:bg-[var(--color-postman-hover-dark)] flex items-center gap-2 transition-colors"><div className="w-3" /> Close Others</button>
        </div>
      )}
      <input type="file" ref={fileInputRef} onChange={handleImport} style={{ display: 'none' }} accept=".json" />
    </div>
  );
};

const AutocompleteDropdown: React.FC<{ suggestions: string[], activeIndex: number, onSelect: (s: string) => void, x: number, y: number }> = ({ suggestions, activeIndex, onSelect, x, y }) => {
  if (suggestions.length === 0) return null;
  const isVar = /\{\{[^{}]*$/.test((document.activeElement as any)?.value.substring(0, (document.activeElement as any)?.selectionStart || 0) || '');
  return <div className="fixed z-[100] bg-white dark:bg-[#252525] border border-[#ededeb] dark:border-[#2f2f2f] rounded-lg shadow-2xl max-h-48 overflow-y-auto min-w-[160px] py-1" style={{ top: `${y}px`, left: `${x}px` }}>
    {suggestions.map((s, i) => <div key={s} onClick={() => onSelect(s)} className={`px-4 py-2 text-xs cursor-pointer flex items-center gap-2 transition-colors ${i === activeIndex ? 'bg-blue-600 text-white' : 'hover:bg-[#efefed] dark:hover:bg-[#2c2c2c]'}`}><span className="w-4 h-4 rounded bg-blue-500/10 text-blue-500 flex items-center justify-center font-bold text-[9px]">{isVar ? 'V' : 'H'}</span><span className="truncate">{s}</span></div>)}
  </div>;
};

const EnvironmentModal: React.FC<{ isOpen: boolean, onClose: () => void, environments: Environment[], setEnvironments: (e: Environment[]) => void, setDeleteConfirm: (v: any) => void }> = ({ isOpen, onClose, environments, setEnvironments, setDeleteConfirm }) => {
  const [selectedId, setSelectedId] = useState<string>(environments[0]?.id);
  const selectedEnv = environments.find(e => e.id === selectedId);
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState('');
  if (!isOpen) return null;
  const add = () => { if (newName.trim()) { const ne = { id: Date.now().toString(), name: newName.trim(), variables: [] }; setEnvironments([...environments, ne]); setSelectedId(ne.id); setNewName(''); setIsAdding(false); } };
  return <div className="fixed inset-0 bg-black/40 backdrop-blur-[2px] flex items-center justify-center z-[100] p-4">
    <div className="bg-white dark:bg-[#1e1e1e] w-full max-w-2xl rounded-2xl shadow-2xl flex flex-col max-h-[80vh] overflow-hidden border border-[#ededeb] dark:border-[#2f2f2f]">
      <div className="p-6 border-b border-[#ededeb] dark:border-[#2f2f2f] flex justify-between items-center"><h2 className="text-sm font-bold uppercase tracking-widest opacity-40">Environments</h2><button onClick={onClose} className="p-2 hover:bg-[#efefed] dark:hover:bg-[#2c2c2c] rounded-full transition-colors"><X size={18} /></button></div>
      <div className="flex-1 flex overflow-hidden">
        <div className="w-1/3 border-r border-[#ededeb] dark:border-[#2f2f2f] p-4 bg-[#fbfbfa] dark:bg-[#202020] overflow-y-auto">
          {isAdding ? <div className="mb-4 p-3 bg-white dark:bg-[#2c2c2c] rounded-xl border border-blue-500/50 shadow-sm"><input autoFocus placeholder="Name" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); if (e.key === 'Escape') setIsAdding(false); }} className="w-full bg-transparent border-none outline-none text-sm mb-2" /><div className="flex justify-end gap-2"><button onClick={() => setIsAdding(false)} className="text-[10px] opacity-50">Cancel</button><button onClick={add} className="text-[10px] bg-blue-600 text-white px-2 py-0.5 rounded">Add</button></div></div> : <button onClick={() => setIsAdding(true)} className="w-full mb-4 flex items-center justify-center gap-2 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-blue-500/20 active:scale-[0.98]"><Plus size={14} /> New</button>}
          <div className="space-y-1">{environments.map(e => <div key={e.id} onClick={() => setSelectedId(e.id)} className={`p-2.5 rounded-lg cursor-pointer text-xs flex justify-between items-center group transition-all ${selectedId === e.id ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/20' : 'hover:bg-[#efefed] dark:hover:bg-[#2c2c2c]'}`}><span className="truncate">{e.name}</span>{e.id !== 'no-env' && <button onClick={(e2) => { e2.stopPropagation(); setDeleteConfirm({ type: 'env', id: e.id }); }} className={`opacity-0 group-hover:opacity-100 transition-opacity ${selectedId === e.id ? 'text-blue-200 hover:text-white' : 'text-red-400'}`}><Trash2 size={12} /></button>}</div>)}</div>
        </div>
        <div className="flex-1 p-8 overflow-y-auto bg-white dark:bg-[#1e1e1e]">
          {selectedEnv ? <div>
            <div className="mb-8"><label className="text-[10px] font-bold uppercase tracking-widest opacity-30 mb-2 block">Environment Name</label><input type="text" value={selectedEnv.name} onChange={(e) => setEnvironments(environments.map(en => en.id === selectedEnv.id ? { ...en, name: e.target.value } : en))} className="w-full bg-transparent border-none border-b border-[#ededeb] dark:border-[#2f2f2f] focus:border-blue-500/50 py-1 outline-none text-lg font-bold transition-all" disabled={selectedEnv.id === 'no-env'} /></div>
            <label className="text-[10px] font-bold uppercase tracking-widest opacity-30 mb-4 block">Variables</label>
            <div className="space-y-3 mb-6">{selectedEnv.variables.map((v, i) => <div key={i} className="flex gap-3 items-center group/v"><input placeholder="Key" value={v.key} onChange={(e) => { const nv = [...selectedEnv.variables]; nv[i].key = e.target.value; setEnvironments(environments.map(en => en.id === selectedEnv.id ? { ...en, variables: nv } : en)); }} className="flex-1 bg-[#f7f7f5] dark:bg-[#252525] border border-[#ededeb] dark:border-[#2f2f2f] rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500/50 transition-all" /><input placeholder="Value" value={v.value} onChange={(e) => { const nv = [...selectedEnv.variables]; nv[i].value = e.target.value; setEnvironments(environments.map(en => en.id === selectedEnv.id ? { ...en, variables: nv } : en)); }} className="flex-1 bg-[#f7f7f5] dark:bg-[#252525] border border-[#ededeb] dark:border-[#2f2f2f] rounded-lg px-3 py-2 text-sm outline-none focus:border-blue-500/50 transition-all" /><button onClick={() => { const nv = selectedEnv.variables.filter((_, idx) => idx !== i); setEnvironments(environments.map(en => en.id === selectedEnv.id ? { ...en, variables: nv } : en)); }} className="opacity-0 group-hover/v:opacity-100 p-2 text-red-400 hover:bg-red-50 dark:hover:bg-red-900/10 rounded-lg transition-all"><Trash2 size={14} /></button></div>)}</div>
            <button onClick={() => setEnvironments(environments.map(en => en.id === selectedEnv.id ? { ...en, variables: [...en.variables, { key: '', value: '' }] } : en))} className="text-xs font-bold text-blue-600 dark:text-blue-400 flex items-center gap-2 hover:bg-blue-50 dark:hover:bg-blue-900/10 px-3 py-2 rounded-xl transition-all"><Plus size={14} /> Add Variable</button>
          </div> : <div className="h-full flex items-center justify-center text-gray-300 uppercase tracking-widest text-[10px] font-bold">Select environment</div>}
        </div>
      </div>
    </div>
  </div>;
};

const ExportModal: React.FC<{ isOpen: boolean, onClose: () => void, serviceCode: string, setServiceCode: (v: string) => void, onExport: () => void, groups: ApiGroup[], selectedRequestIds: Set<string>, setSelectedRequestIds: React.Dispatch<React.SetStateAction<Set<string>>> }> = ({ isOpen, onClose, serviceCode, setServiceCode, onExport, groups, selectedRequestIds, setSelectedRequestIds }) => {
  if (!isOpen) return null;
  const toggleReq = (id: string) => setSelectedRequestIds((prev: Set<string>) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleGrp = (g: ApiGroup) => {
    const getAll = (grp: ApiGroup): string[] => { let ids = grp.requests.map(r => r.id); grp.groups?.forEach(s => ids = [...ids, ...getAll(s)]); return ids; };
    const all = getAll(g); const allSel = all.every(id => selectedRequestIds.has(id));
    setSelectedRequestIds((prev: Set<string>) => { const n = new Set(prev); if (allSel) all.forEach(id => n.delete(id)); else all.forEach(id => n.add(id)); return n; });
  };
  const renderTree = (items: ApiGroup[], level = 0) => items.map(g => {
    const all = (function get(grp: ApiGroup): string[] { let ids = grp.requests.map(r => r.id); grp.groups?.forEach(s => ids = [...ids, ...get(s)]); return ids; })(g);
    const sel = all.filter(id => selectedRequestIds.has(id)).length;
    return <div key={g.id} className="mb-1">
      <div className="flex items-center gap-2 py-1.5 px-3 hover:bg-[#efefed] dark:hover:bg-[#2c2c2c] rounded-lg cursor-pointer" style={{ paddingLeft: `${level * 16 + 12}px` }} onClick={() => toggleGrp(g)}>
        <input type="checkbox" checked={sel === all.length && all.length > 0} ref={el => { if (el) el.indeterminate = sel > 0 && sel < all.length; }} onChange={() => {}} className="custom-checkbox" />
        <Folder size={14} className="opacity-30" /> <span className="text-xs font-bold">{g.name}</span> <span className="text-[9px] opacity-30 ml-auto">{sel}/{all.length}</span>
      </div>
      {g.groups && renderTree(g.groups, level + 1)}
      {g.requests.map(r => <div key={r.id} className="flex items-center gap-2 py-1.5 px-3 hover:bg-[#efefed] dark:hover:bg-[#2c2c2c] rounded-lg cursor-pointer" style={{ paddingLeft: `${(level + 1) * 16 + 12}px` }} onClick={() => toggleReq(r.id)}><input type="checkbox" checked={selectedRequestIds.has(r.id)} onChange={() => {}} className="custom-checkbox" /><span className={`text-[9px] font-black w-8 ${r.method === 'GET' ? 'text-green-500' : 'text-blue-500'}`}>{r.method}</span><span className="text-xs opacity-70 truncate">{r.name}</span></div>)}
    </div>;
  });
  return <div className="fixed inset-0 bg-black/40 backdrop-blur-[2px] flex items-center justify-center z-[100] p-4">
    <div className="bg-white dark:bg-[#1e1e1e] w-full max-w-md rounded-2xl shadow-2xl border border-[#ededeb] dark:border-[#2f2f2f] overflow-hidden flex flex-col max-h-[90vh]">
      <div className="p-8 border-b border-[#ededeb] dark:border-[#2f2f2f]"><h2 className="text-lg font-black tracking-tight mb-6 flex items-center gap-2"><Upload size={20} className="text-blue-500" /> Export IDL</h2><label className="text-[10px] font-bold uppercase tracking-widest opacity-30 mb-2 block">Service Code</label><input autoFocus value={serviceCode} onChange={(e) => setServiceCode(e.target.value)} placeholder="e.g. las_ai_dev" className="w-full bg-[#f7f7f5] dark:bg-[#252525] border border-[#ededeb] dark:border-[#2f2f2f] rounded-xl px-4 py-3 text-sm outline-none focus:border-blue-500/50 shadow-sm transition-all" /></div>
      <div className="flex-1 overflow-y-auto p-6 bg-[#fbfbfa] dark:bg-[#191919]"><div className="flex justify-between mb-4 px-2"><label className="text-[10px] font-bold uppercase tracking-widest opacity-30">Select APIs</label><div className="flex gap-3"><button onClick={() => { const ids: string[] = []; const coll = (gs: ApiGroup[]) => gs.forEach(gr => { gr.requests.forEach(req => ids.push(req.id)); coll(gr.groups || []); }); coll(groups); setSelectedRequestIds(new Set(ids)); }} className="text-[10px] font-bold text-blue-500 uppercase hover:underline">All</button><button onClick={() => setSelectedRequestIds(new Set())} className="text-[10px] font-bold opacity-30 uppercase hover:underline">None</button></div></div><div className="bg-white dark:bg-[#252525] border border-[#ededeb] dark:border-[#2f2f2f] rounded-xl p-2 min-h-[250px] shadow-inner">{renderTree(groups)}</div></div>
      <div className="p-8 border-t border-[#ededeb] dark:border-[#2f2f2f] bg-white dark:bg-[#1e1e1e] flex flex-col gap-4"><div className="flex justify-between items-center"><span className="text-xs font-bold opacity-40">{selectedRequestIds.size} SELECTED</span><div className="flex gap-2"><button onClick={onClose} className="px-5 py-2.5 text-xs font-bold uppercase tracking-widest opacity-40 hover:opacity-100 transition-opacity">Cancel</button><button onClick={onExport} disabled={selectedRequestIds.size === 0} className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-lg shadow-blue-500/20 active:scale-95 disabled:opacity-20 disabled:grayscale">Export</button></div></div></div>
    </div>
  </div>;
};

const ConfirmDeleteModal: React.FC<{ isOpen: boolean, onClose: () => void, onConfirm: () => void, title: string, message: string }> = ({ isOpen, onClose, onConfirm, title, message }) => {
  if (!isOpen) return null;
  return <div className="fixed inset-0 bg-black/40 backdrop-blur-[2px] flex items-center justify-center z-[110] p-4">
    <div className="bg-white dark:bg-[#1e1e1e] w-full max-w-sm rounded-2xl shadow-2xl p-8 border border-[#ededeb] dark:border-[#2f2f2f] animate-in fade-in zoom-in-95"><h2 className="text-lg font-black tracking-tight mb-2">{title}</h2><p className="text-sm opacity-50 mb-8 leading-relaxed">{message}</p><div className="flex justify-end gap-2"><button onClick={onClose} className="px-5 py-2.5 text-xs font-bold uppercase tracking-widest opacity-40 hover:opacity-100 transition-opacity">Keep it</button><button onClick={() => { onConfirm(); onClose(); }} className="px-6 py-2.5 bg-red-500 hover:bg-red-600 text-white rounded-xl text-xs font-bold transition-all shadow-lg shadow-red-500/20 active:scale-95">Delete</button></div></div>
  </div>;
};

const GroupItem: React.FC<{ group: ApiGroup, activeRequest: ApiRequest, setActiveRequest: any, openTab: any, selectedGroupId: string, setSelectedGroupId: any, expandedGroups: Set<string>, toggleGroup: any, addGroup: any, addRequest: any, deleteGroup: any, duplicateRequest: any, moveRequest: any, setGroups: any, groups: ApiGroup[], isAddingGroup: boolean, parentGroupId: string | null, newGroupName: string, setNewGroupName: any, handleAddGroup: any, setIsAddingGroup: any, loadingIds: Set<string> }> = ({ group, activeRequest, setActiveRequest, openTab, selectedGroupId, setSelectedGroupId, expandedGroups, toggleGroup, addGroup, addRequest, deleteGroup, duplicateRequest, moveRequest, setGroups, groups, isAddingGroup, parentGroupId, newGroupName, setNewGroupName, handleAddGroup, setIsAddingGroup, loadingIds }) => {
  const isExp = expandedGroups.has(group.id);
  const [isDragOverGroup, setIsDragOverGroup] = useState(false);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dropPosition, setDropPosition] = useState<'before' | 'after' | null>(null);

  const handleDragOverRequest = (e: React.DragEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const position = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after';
    if (dropTargetId !== id || dropPosition !== position) {
      setDropTargetId(id);
      setDropPosition(position);
    }
    setIsDragOverGroup(false);
  };

  const handleDropOnRequest = (e: React.DragEvent, idx: number) => {
    e.preventDefault();
    e.stopPropagation();
    const rid = e.dataTransfer.getData('text/plain') || draggedRequestId;
    const finalIdx = dropPosition === 'after' ? idx + 1 : idx;
    setDropTargetId(null);
    setDropPosition(null);
    if (rid) {
      moveRequest(rid, group.id, finalIdx);
    }
    draggedRequestId = null;
  };

  const handleDragOverGroup = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setIsDragOverGroup(true);
    setDropTargetId(null);
  };

  const handleDropOnGroup = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOverGroup(false);
    const rid = e.dataTransfer.getData('text/plain') || draggedRequestId;
    if (rid) {
      moveRequest(rid, group.id);
    }
    draggedRequestId = null;
  };

  return (
    <div className="mb-0.5">
      <div 
        onDragOver={handleDragOverGroup}
        onDragLeave={() => setIsDragOverGroup(false)}
        onDrop={handleDropOnGroup}
        className={`flex items-center justify-between py-1.5 px-2 rounded-md cursor-pointer group/i transition-all ${selectedGroupId === group.id ? 'bg-[#efefed] dark:bg-[#2c2c2c]' : 'hover:bg-[#efefed]/50 dark:hover:bg-[#2c2c2c]/50'} ${isDragOverGroup ? 'ring-2 ring-blue-500 bg-blue-500/10' : ''}`}
      >
        <div className="flex items-center gap-1.5 flex-1 truncate" onClick={() => { toggleGroup(group.id); setSelectedGroupId(group.id); }}>
          <span className="opacity-30">{isExp ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
          <Folder size={14} className={selectedGroupId === group.id ? 'text-blue-500' : 'opacity-30'} />
          <span className={`text-xs truncate ${selectedGroupId === group.id ? 'font-bold' : 'opacity-70'}`}>{group.name}</span>
        </div>
        <div className="flex gap-0.5 opacity-0 group-hover/i:opacity-100 transition-opacity">
          <button onClick={(e) => { e.stopPropagation(); addRequest(group.id); }} className="p-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded text-gray-400"><Plus size={12} /></button>
          <button onClick={(e) => { e.stopPropagation(); addGroup(group.id); }} className="p-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded text-gray-400"><FolderPlus size={12} /></button>
          {group.id !== 'default' && <button onClick={(e) => { e.stopPropagation(); deleteGroup(group.id); }} className="p-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded text-gray-400 hover:text-red-500"><Trash2 size={12} /></button>}
        </div>
      </div>
      
      {isExp && (
        <div className="ml-3.5 border-l border-[#ededeb] dark:border-[#2f2f2f] pl-1.5 mt-0.5 space-y-0.5">
          {isAddingGroup && parentGroupId === group.id && (
            <div className="p-2 bg-white dark:bg-[#2c2c2c] rounded-lg border border-blue-500/50 shadow-sm">
              <input autoFocus placeholder="..." value={newGroupName} onChange={(e) => setNewGroupName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleAddGroup(); if (e.key === 'Escape') setIsAddingGroup(false); }} className="w-full bg-transparent border-none outline-none text-xs" />
            </div>
          )}
          
          {group.groups?.map(s => (
            <GroupItem key={s.id} group={s} activeRequest={activeRequest} setActiveRequest={setActiveRequest} openTab={openTab} selectedGroupId={selectedGroupId} setSelectedGroupId={setSelectedGroupId} expandedGroups={expandedGroups} toggleGroup={toggleGroup} addGroup={addGroup} addRequest={addRequest} deleteGroup={deleteGroup} duplicateRequest={duplicateRequest} moveRequest={moveRequest} setGroups={setGroups} groups={groups} isAddingGroup={isAddingGroup} parentGroupId={parentGroupId} newGroupName={newGroupName} setNewGroupName={setNewGroupName} handleAddGroup={handleAddGroup} setIsAddingGroup={setIsAddingGroup} loadingIds={loadingIds} />
          ))}
          
          {group.requests.map((r, idx) => (
            <div 
              key={r.id} 
              draggable={true} 
              onDragStart={(e) => { 
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', r.id); 
                draggedRequestId = r.id; 
              }} 
              onDragOver={(e) => handleDragOverRequest(e, r.id)} 
              onDragLeave={() => { setDropTargetId(null); setDropPosition(null); }} 
              onDrop={(e) => handleDropOnRequest(e, idx)} 
              onDragEnd={() => { draggedRequestId = null; setDropTargetId(null); }}
              onClick={() => { openTab(r); setSelectedGroupId(group.id); }} 
              className={`relative cursor-pointer py-1.5 px-2 rounded-md flex justify-between items-center group/r transition-all ${activeRequest.id === r.id ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/20' : 'hover:bg-[#efefed]/50 dark:hover:bg-[#2c2c2c]/50 text-gray-500'} ${dropTargetId === r.id && dropPosition === 'before' ? 'border-t-2 border-blue-500' : ''} ${dropTargetId === r.id && dropPosition === 'after' ? 'border-b-2 border-blue-500' : ''}`}
            >
              <span className="truncate flex items-center pointer-events-none">
                {loadingIds.has(r.id) ? (
                  <span className="animate-spin mr-2 text-blue-400"><Settings size={10} /></span>
                ) : (
                  <span className={`text-[8px] font-black mr-2 w-7 uppercase ${activeRequest.id === r.id ? 'text-white' : r.method === 'GET' ? 'text-green-500' : r.method === 'POST' ? 'text-yellow-500' : r.method === 'gRPC' ? 'text-blue-400' : 'text-blue-500'}`}>{r.method}</span>
                )}
                <span className="truncate text-[11px]">{r.name}</span>
              </span>
              <div className="flex gap-1 opacity-0 group-hover/r:opacity-100 transition-opacity">
                <button onClick={(e) => { e.stopPropagation(); duplicateRequest(group.id, r); }} className={activeRequest.id === r.id ? 'text-white/50 hover:text-white' : 'text-gray-400 hover:text-blue-500'}><Copy size={10} /></button>
                <button onClick={(e) => { e.stopPropagation(); setGroups((prev: ApiGroup[]) => prev.map(g => g.id === group.id ? { ...g, requests: g.requests.filter(req => req.id !== r.id) } : g)); }} className={activeRequest.id === r.id ? 'text-white/50 hover:text-white' : 'text-gray-400 hover:text-red-500'}><Trash2 size={10} /></button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const JsonTree: React.FC<{ data: any, isLast?: boolean }> = ({ data, isLast = true }) => {
  const [isExp, setIsExp] = useState(true); const isObj = data !== null && typeof data === 'object'; const isArr = Array.isArray(data);
  if (!isObj) {
    let cls = 'text-blue-600 dark:text-blue-400'; let val = String(data);
    if (typeof data === 'string') { cls = 'text-green-600 dark:text-green-400'; val = `"${data}"`; }
    else if (typeof data === 'boolean') cls = 'text-orange-600 dark:text-orange-400';
    else if (data === null) { cls = 'text-gray-500'; val = 'null'; }
    return <span className="inline-flex"><span className={cls}>{val}</span>{!isLast && <span className="text-gray-500 mr-1">,</span>}</span>;
  }
  const ks = Object.keys(data); const op = isArr ? '[' : '{'; const cl = isArr ? ']' : '}';
  if (ks.length === 0) return <span className="text-gray-500">{op}{cl}{!isLast && ','}</span>;
  return <div className="inline-block w-full">
    <div className="flex items-center gap-1 cursor-pointer hover:bg-black/5 dark:hover:bg-white/5 rounded px-1 -ml-1 select-none w-fit font-bold" onClick={() => setIsExp(!isExp)}>
      <span className="opacity-20">{isExp ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
      <span className="text-gray-400">{op}</span>
      {!isExp && <><span className="text-[10px] opacity-20 mx-1">{isArr ? `${data.length} items` : `${ks.length} keys`}</span><span className="text-gray-400">{cl}{!isLast && ','}</span></>}
    </div>
    {isExp && <><div className="ml-4 border-l border-black/5 dark:border-white/5 pl-3 space-y-0.5">
      {isArr ? data.map((v, i) => <div key={i}><JsonTree data={v} isLast={i === data.length - 1} /></div>) : ks.map((k, i) => <div key={k} className="flex gap-1 flex-wrap"><span className="text-purple-600 dark:text-purple-400 font-bold">"{k}":</span><JsonTree data={data[k]} isLast={i === ks.length - 1} /></div>)}
    </div><div className="text-gray-400">{cl}{!isLast && ','}</div></>}
  </div>;
};

const JsonView: React.FC<{ data: any, isStreaming?: boolean }> = ({ data, isStreaming }) => {
  if (isStreaming && Array.isArray(data)) return <div className="space-y-6">{data.map((c: GrpcChunk, i) => <div key={i} className="border-l-2 border-blue-500/30 pl-4 py-1"><div className="flex items-center gap-2 mb-2 text-[9px] font-black uppercase tracking-widest text-blue-500/50"><Clock size={10} /><span>{c.timestamp}</span></div><JsonTree data={c.data} /></div>)}</div>;
  return <JsonTree data={data} />;
};

export default App;
