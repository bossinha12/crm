import React, { useState, useEffect, useRef } from 'react';
import { collection, onSnapshot, query, orderBy, doc, updateDoc, addDoc, getDoc, setDoc, getDocs, deleteDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, sanitizeFirestoreData } from '../lib/firebase';
import { uploadToImgBB } from '../lib/imgbb';
import { uploadAudio } from '../lib/audioUpload';
import { useAudioRecorder } from '../lib/useAudioRecorder';
import AudioMessagePlayer from './AudioMessagePlayer';
import ResolvedVideoPlayer from './ResolvedVideoPlayer';
import { Chat, User, Message, ChatStatus, Company, InternalMessage } from '../types';
import { crmAlarm, SOUND_PROFILES, SoundProfileId, getSavedSoundProfileForCompany } from '../lib/audio';
import { 
  MessageSquare, User as UserIcon, Send, LogOut, Phone, ShieldClose, 
  Volume2, VolumeX, Sparkles, Copy, Check, CheckSquare,
  Image as ImageIcon, Camera, Loader2, ExternalLink, X, ShieldCheck, Megaphone,
  Upload, CheckCircle, BellRing, PhoneCall, Clock, Mic, Trash2, Music,
  Lock, Unlock, CheckCircle2, Disc, Video, Film, Download
} from 'lucide-react';
import { formatMessageDateTime } from '../lib/formatters';
import { sendPwaPushNotification } from '../lib/notifications';
import { saveDailySession } from '../lib/session';
import { isBossaStudioCompany, saveStudioDelivery, unlockStudioDownload, deleteStudioDelivery, cleanupStudioDeliveries, downloadMediaFile } from '../lib/studioService';
import InternalTeamChat from './InternalTeamChat';

interface SellerDashboardProps {
  companyId: string;
  company?: Company | null;
  sellerUser: User;
  onLogout: () => void;
  onUpdateUser?: (user: User) => void;
}

export default function SellerDashboard({ companyId, company, sellerUser, onLogout, onUpdateUser }: SellerDashboardProps) {
  const [chats, setAvailableChats] = useState<Chat[]>([]);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [selectedChatMessages, setSelectedChatMessages] = useState<Message[]>([]);
  const [currentResponse, setCurrentResponse] = useState('');
  const [alarmIsSounding, setAlarmIsSounding] = useState(false);
  const [isCopied, setIsCopied] = useState(false);

  // Persistent avatar storage keys (strictly scoped by companyId)
  const avatarStorageKey = `crm_seller_avatar_${companyId}_${sellerUser.id}`;
  const avatarNameKey = `crm_seller_avatar_${companyId}_${sellerUser.name.trim().toLowerCase()}`;

  // Seller Profile Photo State
  const [sellerAvatar, setSellerAvatar] = useState<string | null>(() => {
    if (sellerUser.avatarUrl) return sellerUser.avatarUrl;
    const fromStorage = localStorage.getItem(avatarStorageKey) || 
                        localStorage.getItem(avatarNameKey);
    if (fromStorage) return fromStorage;

    const savedLocal = localStorage.getItem(`atendepro_local_users_${companyId}`);
    if (savedLocal) {
      try {
        const localList: User[] = JSON.parse(savedLocal);
        const match = localList.find(u => u.id === sellerUser.id || u.name.trim().toLowerCase() === sellerUser.name.trim().toLowerCase());
        if (match?.avatarUrl) return match.avatarUrl;
      } catch (e) {}
    }
    return null;
  });
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [avatarSuccessMsg, setAvatarSuccessMsg] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Internal Direct Team Chat with Owner / Management
  const [isInternalChatOpen, setIsInternalChatOpen] = useState(false);
  const [internalChatTargetChannel, setInternalChatTargetChannel] = useState<'admin' | 'all'>('admin');
  const [unreadInternalMsgs, setUnreadInternalMsgs] = useState(0);
  const [lastAdminNotice, setLastAdminNotice] = useState<string | null>(null);
  const [companySellers, setCompanySellers] = useState<User[]>([]);

  // Image Upload State
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // Audio Recording & Upload State
  const { 
    isRecording, 
    formattedTime, 
    error: audioRecError, 
    startRecording, 
    stopRecording, 
    cancelRecording 
  } = useAudioRecorder();
  const [isUploadingAudio, setIsUploadingAudio] = useState(false);
  const audioFileInputRef = useRef<HTMLInputElement>(null);

  // Video Upload State
  const [isUploadingVideo, setIsUploadingVideo] = useState(false);
  const videoFileInputRef = useRef<HTMLInputElement>(null);
  const [previewVideoUrl, setPreviewVideoUrl] = useState<string | null>(null);

  // Keep a synced ref of chats to prevent re-subscriptions in dependent effects
  const chatsRef = useRef<Chat[]>([]);
  const prevNewWaitingCountRef = useRef(0);
  const notifiedReplyTimestampsRef = useRef<Map<string, string>>(new Map());
  const hasLoadedChatsOnceRef = useRef(false);
  useEffect(() => {
    chatsRef.current = chats;
  }, [chats]);

  // Mute preference and auto-registration setup with CRMAlarm
  const [soundMuted, setSoundMuted] = useState(() => {
    const saved = localStorage.getItem('atendepro_sound_muted');
    const isMuted = saved === 'true';
    crmAlarm.setMuted(isMuted);
    return isMuted;
  });

  const soundCompanyKey = company?.slug || companyId;
  const [selectedSoundProfile, setSelectedSoundProfile] = useState<SoundProfileId>(() =>
    getSavedSoundProfileForCompany(soundCompanyKey)
  );
  const [isSoundPickerOpen, setIsSoundPickerOpen] = useState(false);

  useEffect(() => {
    const resolved = crmAlarm.setCompanyContext(soundCompanyKey);
    setSelectedSoundProfile(resolved);
  }, [soundCompanyKey]);

  const handleSelectSoundProfile = (profileId: SoundProfileId) => {
    setSelectedSoundProfile(profileId);
    crmAlarm.setSoundProfile(profileId, soundCompanyKey);
    crmAlarm.unlock();
    crmAlarm.playPreview(profileId);
    markMobileSoundActivated();
  };

  const activeSoundMeta =
    SOUND_PROFILES.find((p) => p.id === selectedSoundProfile) || SOUND_PROFILES[0];

  const [notifPermission, setNotifPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'default';
  });

  const [mobileSoundActivated, setMobileSoundActivated] = useState<boolean>(() => {
    try {
      return localStorage.getItem('atendepro_mobile_sound_activated') === 'true';
    } catch (e) {
      return false;
    }
  });

  const markMobileSoundActivated = () => {
    setMobileSoundActivated(true);
    try {
      localStorage.setItem('atendepro_mobile_sound_activated', 'true');
    } catch (e) {}
  };

  useEffect(() => {
    if (crmAlarm.isAudioReady()) {
      markMobileSoundActivated();
    }
    return crmAlarm.subscribeUnlock((ready) => {
      if (ready) {
        markMobileSoundActivated();
      }
    });
  }, []);

  const requestSellerNotifPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
      if (perm === 'granted') {
        crmAlarm.unlock();
        crmAlarm.playTestBeep();
        crmAlarm.requestScreenWakeLock().catch(() => {});
        markMobileSoundActivated();
        sendPwaPushNotification(`🔔 Alertas Ativados • ${company?.name || 'CRM'}`, {
          body: 'Seu celular vai vibrar e tocar insistentemente quando chegar novo cliente.',
          tag: 'atendepro-seller-notif-ready',
          companyLogo: company?.logoUrl || undefined
        });
      }
    } catch (e) {}
  };

  useEffect(() => {
    if (!soundMuted) {
      crmAlarm.requestScreenWakeLock().catch(() => {});
    } else {
      crmAlarm.releaseScreenWakeLock().catch(() => {});
    }
    return () => {
      crmAlarm.releaseScreenWakeLock().catch(() => {});
    };
  }, [soundMuted]);

  const replyReminderTimersRef = useRef<Map<string, number>>(new Map());

  const toggleSound = () => {
    const nextMuted = !soundMuted;
    setSoundMuted(nextMuted);
    crmAlarm.setMuted(nextMuted);
    localStorage.setItem('atendepro_sound_muted', String(nextMuted));
    
    if (!nextMuted) {
      crmAlarm.unlock();
      crmAlarm.playTestBeep();
      crmAlarm.requestScreenWakeLock().catch(() => {});
      markMobileSoundActivated();
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().then((perm) => setNotifPermission(perm)).catch(() => {});
      }
      const hasUnassignedNew = chatsRef.current.some(c => c.status === ChatStatus.NEW);
      const hasUnreadClientMsg = chatsRef.current.some(c => 
        c.status === ChatStatus.ACTIVE && 
        c.sellerId === sellerUser.id && 
        c.unreadBySeller && 
        c.lastMessageSender === 'client'
      );
      if (hasUnassignedNew) {
        setAlarmIsSounding(true);
        crmAlarm.start();
      } else if (hasUnreadClientMsg) {
        setAlarmIsSounding(false);
        crmAlarm.playClientReplySound();
      }
    } else {
      crmAlarm.stop();
      crmAlarm.releaseScreenWakeLock().catch(() => {});
      setAlarmIsSounding(false);
    }
  };

  // Template Quick Answers
  const replies = [
    'Olá! Me chamo ' + sellerUser.name + ', como posso te ajudar hoje?',
    'Um momento, por favor, estou buscando suas informações no sistema.',
    'Excelente escolha! Temos essa opção disponível para pronta entrega.',
    'Qual seria a melhor forma de pagamento para darmos andamento?',
    'Seu pedido foi registrado! Em breve lhe envio o código para acompanhamento.',
    'Foi um prazer lhe atender! Obrigado pela preferência e até a próxima.'
  ];

  const sellerMessagesContainerRef = useRef<HTMLDivElement>(null);

  // 1. Listen to ALL chats in real-time under this company to check new and current active assignments
  // (Index-free query with robust in-memory sorting to survive missing index errors)
  useEffect(() => {
    const chatsCollectionRef = collection(db, 'companies', companyId, 'chats');

    const unsub = onSnapshot(chatsCollectionRef, (snapshot) => {
      const list: Chat[] = [];
      let newWaitingCount = 0;
      const myUnreadReplies: Chat[] = [];

      snapshot.forEach((d) => {
        const item = { id: d.id, ...d.data() } as Chat;
        list.push(item);

        // 1. APENAS chamados novos sem atendente disparam o alarme em loop:
        if (item.status === ChatStatus.NEW) {
          newWaitingCount++;
        }

        // 2. Cliente JÁ em atendimento com ESTE vendedor que mandou resposta:
        //    Nunca dispara o alarme de novo atendimento e nunca aparece para outro atendente.
        if (
          item.status === ChatStatus.ACTIVE &&
          item.sellerId === sellerUser.id &&
          item.unreadBySeller === true &&
          item.lastMessageSender === 'client'
        ) {
          myUnreadReplies.push(item);
        }
      });

      // Sort in-memory by lastMessageAt descending
      list.sort((a, b) => {
        const timeA = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
        const timeB = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
        return timeB - timeA;
      });

      setAvailableChats(list);

      // A) Alarme em loop SOMENTE para novos clientes aguardando na fila (status === NEW)
      if (newWaitingCount > 0) {
        if (!crmAlarm.getMuted()) {
          setAlarmIsSounding(true);
          crmAlarm.start();
        }

        if (newWaitingCount > prevNewWaitingCountRef.current) {
          const newChat = list.find(c => c.status === ChatStatus.NEW);
          const callerName = newChat?.clientName || 'Novo Cliente';
          const storeName = company?.name || 'Sua Loja';
          sendPwaPushNotification(`🔔 NOVO CLIENTE EM ${storeName.toUpperCase()}`, {
            body: `${callerName} está aguardando atendimento agora! Toque para assumir o chamado.`,
            tag: 'atendepro-seller-alert',
            renotify: true,
            companyLogo: company?.logoUrl || undefined
          });
        }
      } else {
        setAlarmIsSounding(false);
        crmAlarm.stop();
      }
      prevNewWaitingCountRef.current = newWaitingCount;

      // B) Som distinto e único (sem loop!) quando um cliente JÁ em atendimento responde mensagem
      let hasNewActiveReply = false;
      let latestReplyChat: Chat | null = null;
      const activeIdsWithUnread = new Set<string>();

      myUnreadReplies.forEach((replyChat) => {
        activeIdsWithUnread.add(replyChat.id);
        const msgStamp = replyChat.lastMessageAt || replyChat.updatedAt || '1';
        const prevStamp = notifiedReplyTimestampsRef.current.get(replyChat.id);

        if (prevStamp !== msgStamp) {
          notifiedReplyTimestampsRef.current.set(replyChat.id, msgStamp);
          if (hasLoadedChatsOnceRef.current) {
            hasNewActiveReply = true;
            latestReplyChat = replyChat;
          }
        }
      });

      // Limpar registros de chats que já foram lidos ou encerrados
      notifiedReplyTimestampsRef.current.forEach((_stamp: string, cId: string) => {
        if (!activeIdsWithUnread.has(cId)) {
          notifiedReplyTimestampsRef.current.delete(cId);
        }
      });

      if (hasNewActiveReply && latestReplyChat) {
        if (!crmAlarm.getMuted()) {
          crmAlarm.playClientReplySound();
        }
        const replyTarget = latestReplyChat as Chat;
        sendPwaPushNotification(`💬 ${replyTarget.clientName} respondeu no seu atendimento`, {
          body: replyTarget.lastMessage || 'Enviou uma nova mensagem no chat em andamento.',
          tag: `atendepro-reply-${replyTarget.id}`,
          renotify: true,
          companyLogo: company?.logoUrl || undefined
        });

        // 10-second mobile follow-up reminder if reply is still unread by this seller
        const prevTimer = replyReminderTimersRef.current.get(replyTarget.id);
        if (prevTimer) window.clearTimeout(prevTimer);
        const timerId = window.setTimeout(() => {
          replyReminderTimersRef.current.delete(replyTarget.id);
          const stillUnread = chatsRef.current.some(
            (c) =>
              c.id === replyTarget.id &&
              c.status === ChatStatus.ACTIVE &&
              c.sellerId === sellerUser.id &&
              c.unreadBySeller &&
              c.lastMessageSender === 'client'
          );
          if (stillUnread) {
            if (!crmAlarm.getMuted()) {
              crmAlarm.playClientReplySound();
            }
            sendPwaPushNotification(`💬 Lembrete: ${replyTarget.clientName} aguarda resposta`, {
              body: replyTarget.lastMessage || 'Mensagem ainda não visualizada no atendimento.',
              tag: `atendepro-reply-reminder-${replyTarget.id}`,
              renotify: true,
              companyLogo: company?.logoUrl || undefined
            });
          }
        }, 10000);
        replyReminderTimersRef.current.set(replyTarget.id, timerId);
      }

      hasLoadedChatsOnceRef.current = true;
    }, (error) => {
      console.warn("Aviso ao carregar chats do Firestore em tempo real (usando contingência):", error);
    });

    return () => {
      unsub();
      crmAlarm.stop();
      replyReminderTimersRef.current.forEach((tid) => window.clearTimeout(tid));
      replyReminderTimersRef.current.clear();
    };
  }, [companyId, sellerUser.id]);

  // Insistent mobile notification & audio alarm loop while any NEW client is waiting in queue
  useEffect(() => {
    if (soundMuted) return;

    let alertTick = 0;
    const interval = window.setInterval(() => {
      if (crmAlarm.getMuted()) return;
      const waitingChats = chatsRef.current.filter((c) => c.status === ChatStatus.NEW);
      if (waitingChats.length === 0) return;

      crmAlarm.start();
      crmAlarm.resumeIfPlaying();

      const firstWaiting = waitingChats[0];
      const storeName = company?.name || 'Sua Loja';
      alertTick++;
      sendPwaPushNotification(`📞 CHAMANDO: ${firstWaiting?.clientName || 'Novo Cliente'}`, {
        body: `${waitingChats.length > 1 ? `${waitingChats.length} clientes aguardando` : `${firstWaiting?.clientName || 'Cliente'} aguarda atendimento`} em ${storeName}! Toque para atender agora.`,
        tag: `atendepro-seller-alert-${alertTick % 2}`,
        renotify: true,
        silent: false,
        requireInteraction: true,
        vibrate: [500, 200, 500, 200, 800],
        companyLogo: company?.logoUrl || undefined
      });
    }, 6500);

    const onVisibilityOrSwMessage = () => {
      if (document.visibilityState === 'visible' && !crmAlarm.getMuted()) {
        const waitingChats = chatsRef.current.filter((c) => c.status === ChatStatus.NEW);
        if (waitingChats.length > 0) {
          crmAlarm.start();
          crmAlarm.resumeIfPlaying();
        }
      }
    };

    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'NOTIFICATION_CLICKED') {
        crmAlarm.unlock();
        const waitingChats = chatsRef.current.filter((c) => c.status === ChatStatus.NEW);
        if (waitingChats.length > 0 && !crmAlarm.getMuted()) {
          crmAlarm.start();
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibilityOrSwMessage);
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityOrSwMessage);
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [soundMuted, company?.name, company?.logoUrl]);

  // Automatically fetch remote avatar from Firestore on boot to guarantee persistence
  useEffect(() => {
    let isMounted = true;
    const fetchRemoteAvatar = async () => {
      try {
        // 1. Check direct document by sellerUser.id
        const userDocRef = doc(db, 'companies', companyId, 'users', sellerUser.id);
        const snap = await getDoc(userDocRef);
        if (snap.exists()) {
          const data = snap.data();
          if (data?.avatarUrl && isMounted) {
            setSellerAvatar(data.avatarUrl);
            localStorage.setItem(avatarStorageKey, data.avatarUrl);
            localStorage.setItem(avatarNameKey, data.avatarUrl);
            onUpdateUser?.({ ...sellerUser, avatarUrl: data.avatarUrl });
            return;
          }
        }

        // 2. Search users collection by name in case document ID was generated differently
        const usersCol = collection(db, 'companies', companyId, 'users');
        const querySnap = await getDocs(usersCol);
        querySnap.forEach((d) => {
          const u = d.data();
          if (u.name && u.name.trim().toLowerCase() === sellerUser.name.trim().toLowerCase() && u.avatarUrl) {
            if (isMounted) {
              setSellerAvatar(u.avatarUrl);
              localStorage.setItem(avatarStorageKey, u.avatarUrl);
              localStorage.setItem(avatarNameKey, u.avatarUrl);
              onUpdateUser?.({ ...sellerUser, avatarUrl: u.avatarUrl });
            }
          }
        });
      } catch (e) {
        console.warn("Aviso ao buscar avatar remoto no Firestore:", e);
      }
    };

    fetchRemoteAvatar();
    return () => { isMounted = false; };
  }, [companyId, sellerUser.id, sellerUser.name]);

  // Hook to log out if the seller's user document is deleted from Firestore, and sync avatar in real time
  useEffect(() => {
    if (sellerUser.id === 'admin-larissa') return;
    const userDocRef = doc(db, 'companies', companyId, 'users', sellerUser.id);
    const unsubUser = onSnapshot(userDocRef, (snapshot: any) => {
      if (snapshot.exists()) {
        const data = snapshot.data();
        if (data?.avatarUrl && data.avatarUrl !== sellerAvatar) {
          setSellerAvatar(data.avatarUrl);
          localStorage.setItem(avatarStorageKey, data.avatarUrl);
          localStorage.setItem(avatarNameKey, data.avatarUrl);
          onUpdateUser?.({ ...sellerUser, avatarUrl: data.avatarUrl });
        }
      } else if (!snapshot.metadata?.fromCache) {
        alert("Atenção: Seu perfil de vendedor foi removido pelo administrador. Você foi desconectado.");
        onLogout();
      }
    }, (error) => {
      console.warn("Aviso ao monitorar perfil do vendedor no Firestore:", error);
    });
    return () => unsubUser();
  }, [sellerUser.id, companyId, onLogout, sellerAvatar]);

  // Load all sellers for the company context and sync avatar if found
  useEffect(() => {
    const usersCol = collection(db, 'companies', companyId, 'users');
    const unsubUsers = onSnapshot(usersCol, (snapshot) => {
      const list: User[] = [];
      snapshot.forEach((d) => {
        list.push({ id: d.id, ...d.data() } as User);
      });
      setCompanySellers(list);

      // Check if current seller has avatarUrl in the loaded list
      const me = list.find(u => u.id === sellerUser.id || u.name.trim().toLowerCase() === sellerUser.name.trim().toLowerCase());
      if (me?.avatarUrl && me.avatarUrl !== sellerAvatar) {
        setSellerAvatar(me.avatarUrl);
        localStorage.setItem(avatarStorageKey, me.avatarUrl);
        localStorage.setItem(avatarNameKey, me.avatarUrl);
        onUpdateUser?.({ ...sellerUser, avatarUrl: me.avatarUrl });
      }
    }, (error) => {
      console.warn("Aviso ao carregar vendedores:", error);
    });

    return () => unsubUsers();
  }, [companyId, sellerAvatar]);

  // Automatically propagate sellerAvatar to any active chats assigned to this seller
  useEffect(() => {
    if (!sellerAvatar) return;
    chats.forEach(c => {
      if ((c.sellerId === sellerUser.id || c.sellerName === sellerUser.name) && c.sellerAvatar !== sellerAvatar) {
        const cRef = doc(db, 'companies', companyId, 'chats', c.id);
        updateDoc(cRef, { sellerAvatar: sellerAvatar }).catch(() => {});
      }
    });
  }, [chats, sellerAvatar, companyId, sellerUser.id, sellerUser.name]);

  // Ref to hold current notices for instantaneous mark-as-read
  const noticesByMsgIdRef = useRef<Map<string, InternalMessage>>(new Map());

  // Function to mark notices as read both optimistically in UI and in Firestore
  const handleMarkNoticeAsRead = async (channel?: 'admin' | 'all') => {
    // 1. Instantly clear unread count in local state so alert banner vanishes with zero latency
    setUnreadInternalMsgs(0);

    const activeCompId = company?.id || (companyId.startsWith('company_') ? companyId : `company_${companyId}`);
    const altCompId = company?.slug || companyId.replace(/^company_/, '');
    const idsToTarget = Array.from(new Set([activeCompId, altCompId, companyId])).filter(Boolean);

    const identifiers = Array.from(new Set([
      sellerUser.id,
      sellerUser.name,
      sellerUser.name?.toLowerCase()
    ].filter(Boolean))) as string[];

    const unreadEntries: { id: string; data: InternalMessage }[] = [];
    noticesByMsgIdRef.current.forEach((data, msgId) => {
      const isForMe = data.recipientId === sellerUser.id || 
                      data.recipientId === 'all' || 
                      (sellerUser.name && data.recipientName?.trim().toLowerCase() === sellerUser.name.trim().toLowerCase());
      const fromAdmin = data.senderRole === 'admin' || data.senderId?.startsWith('admin');
      const isAlreadyRead = data.readBy && (
        data.readBy.includes(sellerUser.id) ||
        data.readBy.includes(sellerUser.name) ||
        (sellerUser.name && data.readBy.some((r: string) => r?.toLowerCase() === sellerUser.name?.trim().toLowerCase()))
      );

      if (isForMe && fromAdmin && !isAlreadyRead) {
        if (!channel || channel === (data.recipientId === 'all' ? 'all' : 'admin')) {
          unreadEntries.push({ id: msgId, data });
        }
      }
    });

    for (const item of unreadEntries) {
      const updatedReadBy = Array.from(new Set([...(item.data.readBy || []), ...identifiers]));
      // Update in memory map
      noticesByMsgIdRef.current.set(item.id, { ...item.data, readBy: updatedReadBy });

      // Update in Firestore across all company aliases
      for (const cId of idsToTarget) {
        try {
          await updateDoc(doc(db, 'companies', cId, 'internal_messages', item.id), sanitizeFirestoreData({ readBy: updatedReadBy }));
        } catch (e) {}
      }
    }
  };

  // Real-time listener for internal messages from Admin / Management to this Seller or to 'all'
  useEffect(() => {
    const activeCompId = company?.id || (companyId.startsWith('company_') ? companyId : `company_${companyId}`);
    const altCompId = company?.slug || companyId.replace(/^company_/, '');
    const idsToMonitor = Array.from(new Set([activeCompId, altCompId, companyId])).filter(Boolean);

    const unsubs: (() => void)[] = [];

    const updateNoticeState = () => {
      let unread = 0;
      let latestNotice: string | null = null;
      let targetChannel: 'admin' | 'all' = 'admin';

      const allNotices: InternalMessage[] = Array.from(noticesByMsgIdRef.current.values());
      allNotices.sort((a, b) => {
        const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tA - tB;
      });

      allNotices.forEach((data) => {
        const isForMe = data.recipientId === sellerUser.id || 
                        data.recipientId === 'all' || 
                        (sellerUser.name && data.recipientName?.trim().toLowerCase() === sellerUser.name.trim().toLowerCase());
        const fromAdmin = data.senderRole === 'admin' || data.senderId?.startsWith('admin');

        const isAlreadyRead = data.readBy && (
          data.readBy.includes(sellerUser.id) ||
          data.readBy.includes(sellerUser.name) ||
          (sellerUser.name && data.readBy.some((r: string) => r?.toLowerCase() === sellerUser.name?.trim().toLowerCase()))
        );

        if (isForMe && fromAdmin) {
          if (!isAlreadyRead) {
            unread++;
            latestNotice = data.text;
            if (data.recipientId === 'all') {
              targetChannel = 'all';
            } else {
              targetChannel = 'admin';
            }
          }
        }
      });

      setUnreadInternalMsgs(unread);
      setLastAdminNotice(latestNotice);
      setInternalChatTargetChannel(targetChannel);
    };

    idsToMonitor.forEach((cId) => {
      const internalCol = collection(db, 'companies', cId, 'internal_messages');
      const unsub = onSnapshot(internalCol, (snapshot) => {
        snapshot.docChanges().forEach(change => {
          if (change.type === 'removed') {
            noticesByMsgIdRef.current.delete(change.doc.id);
          } else {
            noticesByMsgIdRef.current.set(change.doc.id, { id: change.doc.id, ...change.doc.data() } as InternalMessage);
          }
        });
        if (snapshot.empty && !snapshot.metadata.fromCache) {
          Array.from(noticesByMsgIdRef.current.keys()).forEach(k => {
            const item = noticesByMsgIdRef.current.get(k);
            if (item?.companyId === cId || !item?.companyId) noticesByMsgIdRef.current.delete(k);
          });
        }
        updateNoticeState();
      }, (error) => {
        console.warn(`Aviso ao monitorar mensagens internas do vendedor (${cId}):`, error);
      });
      unsubs.push(unsub);
    });

    return () => {
      unsubs.forEach(u => u());
    };
  }, [companyId, company?.id, company?.slug, sellerUser.id, sellerUser.name]);

  // Hook to automatically unselect the active chat if it gets deleted from resources
  useEffect(() => {
    if (selectedChatId && chats.length > 0) {
      const exists = chats.some(c => c.id === selectedChatId);
      if (!exists) {
        setSelectedChatId(null);
        setSelectedChatMessages([]);
      }
    }
  }, [chats, selectedChatId]);

  // 2. Active Chat Messages list watcher
  // (Index-free query with robust in-memory sorting)
  useEffect(() => {
    if (!selectedChatId) {
      setSelectedChatMessages([]);
      return;
    }

    const messagesRef = collection(db, 'companies', companyId, 'chats', selectedChatId, 'messages');

    const unsubMessages = onSnapshot(messagesRef, (snapshot) => {
      const msgs: Message[] = [];
      snapshot.forEach((d) => {
        msgs.push({ id: d.id, ...d.data() } as Message);
      });

      // Sort in-memory by createdAt ascending
      msgs.sort((a, b) => {
        const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return timeA - timeB;
      });

      setSelectedChatMessages(msgs);

      // Automatically flag messages as read-by-seller when they inspect the tab
      const currentChatObj = chatsRef.current.find(c => c.id === selectedChatId);
      if (currentChatObj && currentChatObj.unreadBySeller) {
        const chatDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId);
        getDoc(chatDocRef).then((snap) => {
          if (snap.exists()) {
            updateDoc(chatDocRef, sanitizeFirestoreData({ unreadBySeller: false })).catch(err => console.log("Erro auto-read vendedor:", err));
          }
        }).catch(err => console.log("Erro ao checar chat antes de auto-read:", err));
      }
    }, (error) => {
      console.warn("Aviso ao carregar mensagens do Firestore em tempo real (usando contingência):", error);
    });

    return () => unsubMessages();
  }, [selectedChatId, companyId]);

  // Scroll to bottom of message container upon receiving or dispatching messages safely
  useEffect(() => {
    if (sellerMessagesContainerRef.current) {
      sellerMessagesContainerRef.current.scrollTop = sellerMessagesContainerRef.current.scrollHeight;
    }
  }, [selectedChatMessages.length]);

  // Avatar Upload Handler
  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert('Por favor, selecione um arquivo de imagem válido (JPG, PNG, WEBP).');
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      alert('A foto deve ter no máximo 10MB.');
      return;
    }

    setIsUploadingAvatar(true);
    setAvatarSuccessMsg(null);

    try {
      // 1. Upload to ImgBB to get a fast, permanent image URL
      const uploadedUrl = await uploadToImgBB(file);
      setSellerAvatar(uploadedUrl);

      // 2. Persistent storage keys (strictly scoped by companyId)
      localStorage.setItem(avatarStorageKey, uploadedUrl);
      localStorage.setItem(avatarNameKey, uploadedUrl);

      // Update current user session preserving today's date stamp
      const updatedUser: User = { ...sellerUser, avatarUrl: uploadedUrl };
      saveDailySession([companyId], updatedUser);
      onUpdateUser?.(updatedUser);

      // 3. Update localStorage users list for this company only
      const savedLocal = localStorage.getItem(`atendepro_local_users_${companyId}`);
      if (savedLocal) {
        try {
          let localList: User[] = JSON.parse(savedLocal);
          localList = localList.map(u => 
            (u.id === sellerUser.id || u.name.trim().toLowerCase() === sellerUser.name.trim().toLowerCase()) 
              ? { ...u, avatarUrl: uploadedUrl } 
              : u
          );
          localStorage.setItem(`atendepro_local_users_${companyId}`, JSON.stringify(localList));
        } catch (e) {}
      }

      // 4. Update Firestore User Profile (using setDoc with merge: true so it creates or updates safely)
      const userDocRef = doc(db, 'companies', companyId, 'users', sellerUser.id);
      await setDoc(userDocRef, sanitizeFirestoreData({
        id: sellerUser.id,
        name: sellerUser.name,
        role: 'seller',
        avatarUrl: uploadedUrl,
        updatedAt: new Date().toISOString()
      }), { merge: true }).catch(err => console.warn("Aviso ao salvar avatar no Firestore por ID:", err));

      // Also search by name in Firestore users in case the seller doc ID is different
      try {
        const usersCol = collection(db, 'companies', companyId, 'users');
        const snap = await getDocs(usersCol);
        snap.forEach(d => {
          const u = d.data();
          if (u.name && u.name.trim().toLowerCase() === sellerUser.name.trim().toLowerCase() && d.id !== sellerUser.id) {
            setDoc(doc(db, 'companies', companyId, 'users', d.id), { avatarUrl: uploadedUrl }, { merge: true }).catch(() => {});
          }
        });
      } catch (e) {}

      // 5. Update current active chats in Firestore with the new avatar
      chatsRef.current.forEach(c => {
        if (c.sellerId === sellerUser.id || c.sellerName === sellerUser.name) {
          const cRef = doc(db, 'companies', companyId, 'chats', c.id);
          updateDoc(cRef, { sellerAvatar: uploadedUrl }).catch(() => {});
        }
      });

      setAvatarSuccessMsg('Sua foto de perfil foi salva com sucesso no ImgBB e no sistema! Ela permanecerá salva permanentemente.');
      setTimeout(() => setAvatarSuccessMsg(null), 5000);
    } catch (err) {
      console.error("Erro ao enviar foto de perfil:", err);
      alert('Não foi possível enviar a foto. Tente novamente ou use outra imagem.');
    } finally {
      setIsUploadingAvatar(false);
      if (avatarInputRef.current) {
        avatarInputRef.current.value = '';
      }
    }
  };

  // Claims a chat from unassigned index list
  const handleClaimChat = async (chat: Chat) => {
    try {
      const chatDocRef = doc(db, 'companies', companyId, 'chats', chat.id);
      
      await updateDoc(chatDocRef, sanitizeFirestoreData({
        status: ChatStatus.ACTIVE,
        sellerId: sellerUser.id,
        sellerName: sellerUser.name,
        sellerAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        unreadBySeller: false,
        updatedAt: new Date().toISOString()
      }));

      // Add a system welcome alert message inside stream
      const messagesRef = collection(db, 'companies', companyId, 'chats', chat.id, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId: chat.id,
        companyId,
        senderType: 'seller',
        senderName: 'Sistema',
        senderAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        text: `O atendimento foi assumido por: **${sellerUser.name}**`,
        createdAt: new Date().toISOString()
      }));

      setSelectedChatId(chat.id);
    } catch (err) {
      console.error("Erro ao aceitar atendimento:", err);
    }
  };

  const handleSendResponse = async (e: React.FormEvent, customText?: string) => {
    if (e) e.preventDefault();
    const finalMsgText = (customText || currentResponse).trim();
    if (!finalMsgText || !selectedChatId) return;

    if (!customText) {
      setCurrentResponse('');
    }

    try {
      const messagesRef = collection(db, 'companies', companyId, 'chats', selectedChatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId: selectedChatId,
        companyId,
        senderType: 'seller',
        senderName: sellerUser.name,
        senderAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        text: finalMsgText,
        createdAt: new Date().toISOString()
      }));

      const chatDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId);
      await updateDoc(chatDocRef, sanitizeFirestoreData({
        lastMessage: finalMsgText,
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'seller',
        sellerAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        unreadByClient: true,
        unreadBySeller: false,
        updatedAt: new Date().toISOString()
      }));
    } catch (err) {
      console.error("Erro ao enviar mensagem:", err);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedChatId) return;

    if (!file.type.startsWith('image/')) {
      setUploadError('Por favor selecione um arquivo de imagem válido (JPG, PNG, WEBP).');
      setTimeout(() => setUploadError(null), 4000);
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      setUploadError('A imagem deve ter no máximo 15MB.');
      setTimeout(() => setUploadError(null), 4000);
      return;
    }

    setIsUploadingImage(true);
    setUploadError(null);

    try {
      // Upload directly to ImgBB (hosted outside database)
      const imageUrl = await uploadToImgBB(file);

      // Save message in Firestore with image URL only
      const messagesRef = collection(db, 'companies', companyId, 'chats', selectedChatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId: selectedChatId,
        companyId,
        senderType: 'seller',
        senderName: sellerUser.name,
        senderAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        text: '📷 Foto do produto enviada',
        imageUrl,
        createdAt: new Date().toISOString()
      }));

      const chatDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId);
      await updateDoc(chatDocRef, sanitizeFirestoreData({
        lastMessage: '📷 Foto',
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'seller',
        sellerAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        unreadByClient: true,
        unreadBySeller: false,
        updatedAt: new Date().toISOString()
      }));
    } catch (err) {
      console.error("Erro ao enviar imagem pelo vendedor:", err);
      setUploadError(err instanceof Error ? err.message : 'Erro ao enviar imagem ao ImgBB.');
      setTimeout(() => setUploadError(null), 4000);
    } finally {
      setIsUploadingImage(false);
      if (imageInputRef.current) {
        imageInputRef.current.value = '';
      }
    }
  };

  const handleFinishAndSendAudio = async () => {
    if (!selectedChatId || !isRecording) return;
    try {
      const { blob, duration } = await stopRecording();
      await sendAudioResponse(blob, duration);
    } catch (err: any) {
      console.error('Erro ao parar gravação do vendedor:', err);
      setUploadError(err.message || 'Erro ao finalizar gravação de áudio.');
      setTimeout(() => setUploadError(null), 4000);
    }
  };

  const handleAudioFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedChatId) return;

    const isAudioType = file.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|weba|flac|wma)$/i.test(file.name);
    if (!isAudioType) {
      setUploadError('Selecione um arquivo de áudio ou música válido (MP3, WAV, OGG, M4A, etc).');
      setTimeout(() => setUploadError(null), 4000);
      return;
    }

    if (file.size > 25 * 1024 * 1024) {
      setUploadError('O arquivo de áudio deve ter no máximo 25MB.');
      setTimeout(() => setUploadError(null), 4000);
      return;
    }

    // Try detecting audio duration before sending
    let duration = 0;
    try {
      const objUrl = URL.createObjectURL(file);
      const audioProbe = new Audio(objUrl);
      await new Promise<void>((resolve) => {
        audioProbe.onloadedmetadata = () => {
          if (audioProbe.duration && !isNaN(audioProbe.duration) && isFinite(audioProbe.duration)) {
            duration = Math.round(audioProbe.duration);
          }
          URL.revokeObjectURL(objUrl);
          resolve();
        };
        audioProbe.onerror = () => {
          URL.revokeObjectURL(objUrl);
          resolve();
        };
        setTimeout(resolve, 1500);
      });
    } catch (e) {}

    const cleanLabel = file.name ? `🎵 ${file.name}` : '🎵 Áudio (MP3)';
    await sendAudioResponse(file, duration, cleanLabel);
    if (audioFileInputRef.current) audioFileInputRef.current.value = '';
  };

  const sendAudioResponse = async (fileOrBlob: Blob | File, duration?: number, customLabel?: string) => {
    if (!selectedChatId) return;
    setIsUploadingAudio(true);
    setUploadError(null);

    const messageText = customLabel || '🎤 Mensagem de Voz';
    const isStudio = isBossaStudioCompany(company, companyId);

    try {
      // 1. Upload para o banco Turso em chunks (0 bytes pesados no Firestore!)
      const { audioUrl } = await uploadAudio(fileOrBlob);

      let deliveryId: string | undefined = undefined;

      // 2. Se for a Produtora Bossa: salva o registro no banco de dados Turso (bossa)
      if (isStudio) {
        try {
          const currentChat = chats.find(c => c.id === selectedChatId);
          const studioRes = await saveStudioDelivery({
            chatId: selectedChatId,
            clientName: currentChat?.clientName || 'Cliente',
            clientPhone: currentChat?.clientPhone,
            title: customLabel ? `Prévia: ${customLabel.replace(/^[🎤🎵]\s*/, '')}` : 'Prévia de Gravação (Spot / Vinheta)',
            mediaType: 'audio',
            previewUrl: audioUrl,
            previewName: (fileOrBlob instanceof File) ? fileOrBlob.name : 'Previa_Audio.mp3',
            audioDuration: duration,
          });
          deliveryId = studioRes.deliveryId;
        } catch (tursoErr) {
          console.warn('Aviso: Não foi possível sincronizar prévia com Turso:', tursoErr);
        }
      }

      // Save message in Firestore with short reference only
      const messagesRef = collection(db, 'companies', companyId, 'chats', selectedChatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId: selectedChatId,
        companyId,
        senderType: 'seller',
        senderName: sellerUser.name,
        senderAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        text: messageText,
        audioUrl,
        audioDuration: duration || null,
        isStudioDelivery: isStudio,
        deliveryId: deliveryId || null,
        downloadUnlocked: false,
        fileName: (fileOrBlob instanceof File) ? fileOrBlob.name : 'Audio_Final.mp3',
        createdAt: new Date().toISOString()
      }));

      const chatDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId);
      await updateDoc(chatDocRef, sanitizeFirestoreData({
        lastMessage: isStudio ? `🔒 Prévia: ${messageText}` : messageText,
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'seller',
        sellerAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        unreadByClient: true,
        unreadBySeller: false,
        updatedAt: new Date().toISOString()
      }));
    } catch (err) {
      console.error("Erro ao enviar áudio pelo vendedor:", err);
      setUploadError(err instanceof Error ? err.message : 'Erro ao processar áudio.');
      setTimeout(() => setUploadError(null), 6000);
    } finally {
      setIsUploadingAudio(false);
    }
  };

  // Handle Video Upload from PC (MP4, WEBM, MOV, etc.)
  const handleVideoFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedChatId) return;

    const isVideoType = file.type.startsWith('video/') || /\.(mp4|webm|mov|mkv|avi)$/i.test(file.name);
    if (!isVideoType) {
      setUploadError('Selecione um arquivo de vídeo válido (MP4, WEBM, MOV).');
      setTimeout(() => setUploadError(null), 4000);
      return;
    }

    if (file.size > 80 * 1024 * 1024) {
      setUploadError('O arquivo de vídeo deve ter no máximo 80MB.');
      setTimeout(() => setUploadError(null), 4000);
      return;
    }

    setIsUploadingVideo(true);
    setUploadError(null);

    const isStudio = isBossaStudioCompany(company, companyId);
    const videoLabel = `🎬 ${file.name || 'Vídeo / Produção Audiovisual'}`;

    try {
      // Upload para o banco Turso em chunks (0 bytes pesados no Firestore!)
      const { audioUrl: videoUrl } = await uploadAudio(file);

      let deliveryId: string | undefined = undefined;

      // Se for a Produtora Bossa: salva o registro no banco de dados Turso (bossa)
      if (isStudio) {
        try {
          const currentChat = chats.find(c => c.id === selectedChatId);
          const studioRes = await saveStudioDelivery({
            chatId: selectedChatId,
            clientName: currentChat?.clientName || 'Cliente',
            clientPhone: currentChat?.clientPhone,
            title: `Vídeo: ${file.name}`,
            mediaType: 'video',
            previewUrl: videoUrl,
            previewName: file.name,
          });
          deliveryId = studioRes.deliveryId;
        } catch (tursoErr) {
          console.warn('Aviso: Não foi possível sincronizar vídeo com Turso:', tursoErr);
        }
      }

      // Save message in Firestore
      const messagesRef = collection(db, 'companies', companyId, 'chats', selectedChatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId: selectedChatId,
        companyId,
        senderType: 'seller',
        senderName: sellerUser.name,
        senderAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        text: videoLabel,
        videoUrl,
        isStudioDelivery: isStudio,
        deliveryId: deliveryId || null,
        downloadUnlocked: false,
        fileName: file.name,
        createdAt: new Date().toISOString()
      }));

      const chatDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId);
      await updateDoc(chatDocRef, sanitizeFirestoreData({
        lastMessage: isStudio ? `🔒 Prévia Vídeo: ${file.name}` : `🎬 ${file.name}`,
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'seller',
        sellerAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        unreadByClient: true,
        unreadBySeller: false,
        updatedAt: new Date().toISOString()
      }));
    } catch (err) {
      console.error('Erro ao enviar vídeo:', err);
      setUploadError(err instanceof Error ? err.message : 'Erro ao processar vídeo.');
      setTimeout(() => setUploadError(null), 6000);
    } finally {
      setIsUploadingVideo(false);
      if (videoFileInputRef.current) videoFileInputRef.current.value = '';
    }
  };

  // EXCLUIR PROJETO DO BANCO TURSO & FIRESTORE (Evitar lixo / serviços antigos)
  const handleDeleteProjectFromDatabase = async (messageId: string, deliveryId?: string, mediaUrl?: string) => {
    if (!selectedChatId) return;
    if (!confirm('Deseja EXCLUIR este projeto definitivamente do banco de dados Turso e do chat para não acumular lixo/espaço?')) return;

    try {
      // 1. Deletar do banco Turso bossa (entrega + chunks de mídia)
      if (deliveryId || mediaUrl) {
        await deleteStudioDelivery(deliveryId, [mediaUrl]);
      }

      // 2. Deletar a mensagem do Firestore
      const msgDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId, 'messages', messageId);
      await deleteDoc(msgDocRef);

      alert('Projeto excluído com sucesso do banco de dados Turso e do chat!');
    } catch (err) {
      console.error('Erro ao excluir projeto do banco:', err);
      alert('Erro ao excluir do banco de dados: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  // LIMPEZA EM MASSA DO BANCO TURSO PARA A PRODUTORA
  const handleCleanupAllCompletedTursoProjects = async () => {
    if (!confirm('Deseja excluir do banco de dados Turso todos os projetos antigos já ENTREGUES e PAGOS? Isso não afeta o histórico de texto.')) return;
    try {
      const res = await cleanupStudioDeliveries('completed');
      alert(`Limpeza do Turso concluída com sucesso! ${res.message}`);
    } catch (err) {
      alert('Erro ao limpar Turso: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  // STUDIO EXCLUSIVE: Liberação de Download (Pago) via Turso bossa
  const handleUnlockStudioMessage = async (messageId: string, deliveryId?: string, mediaType: 'audio' | 'video' = 'audio') => {
    if (!selectedChatId) return;
    if (!confirm('Confirma que o cliente efetuou o pagamento e deseja LIBERAR o botão de download agora?')) return;

    try {
      // 1. Atualizar em tempo real no Firestore IMEDIATAMENTE (O cliente vê na hora sem F5)
      const msgDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId, 'messages', messageId);
      await updateDoc(msgDocRef, sanitizeFirestoreData({
        isStudioDelivery: true,
        downloadUnlocked: true,
        unlockedAt: new Date().toISOString()
      }));

      // 2. Atualizar documento principal do chat para disparar o ouvinte em tempo real
      const chatDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId);
      await updateDoc(chatDocRef, sanitizeFirestoreData({
        hasUnlockedMedia: true,
        lastUnlockedMessageId: messageId,
        lastUnlockedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }));

      // 3. Notificar no chat com mensagem automática
      const messagesRef = collection(db, 'companies', companyId, 'chats', selectedChatId, 'messages');
      const mediaNameText = mediaType === 'video' ? 'vídeo em alta resolução' : 'arquivo de áudio em alta qualidade';
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId: selectedChatId,
        companyId,
        senderType: 'seller',
        senderName: 'Produtora Bossa',
        senderAvatar: sellerAvatar || sellerUser.avatarUrl || null,
        text: `🎉 Pagamento confirmado! O seu ${mediaNameText} foi liberado para download acima. Obrigado pela preferência!`,
        createdAt: new Date().toISOString()
      }));

      // 4. Sincronizar no banco Turso bossa de forma resiliente
      if (deliveryId) {
        unlockStudioDownload(deliveryId, sellerUser.name).catch(err => {
          console.warn('Aviso ao sincronizar liberação no Turso:', err);
        });
      }

      alert('Download liberado com sucesso! O botão de download já apareceu na tela do cliente sem precisar de F5.');
    } catch (err) {
      console.error('Erro ao liberar download de estúdio:', err);
      alert('Erro ao liberar download: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const handleCloseChat = async () => {
    if (!selectedChatId) return;
    if (!confirm('Tem certeza de que deseja CONCLUIR e ARQUIVAR este atendimento?')) return;

    try {
      const chatDocRef = doc(db, 'companies', companyId, 'chats', selectedChatId);
      await updateDoc(chatDocRef, sanitizeFirestoreData({
        status: ChatStatus.CLOSED,
        updatedAt: new Date().toISOString()
      }));

      // System notification
      const messagesRef = collection(db, 'companies', companyId, 'chats', selectedChatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId: selectedChatId,
        companyId,
        senderType: 'seller',
        senderName: 'Sistema',
        text: `--- Atendimento encerrado por ${sellerUser.name} ---`,
        createdAt: new Date().toISOString()
      }));

      setSelectedChatId(null);
    } catch (err) {
      console.error(err);
    }
  };

  const handleCopyLink = () => {
    const slug = (company?.slug || (companyId === 'atendepro_default' ? '' : companyId.replace(/^company_/, ''))).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const clientLink = slug
      ? `${window.location.origin}/app/${slug}/client/`
      : `${window.location.origin}/?view=client`;
    navigator.clipboard.writeText(clientLink);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  const handleSelectChat = async (chatId: string) => {
    setSelectedChatId(chatId);
    try {
      const chatDocRef = doc(db, 'companies', companyId, 'chats', chatId);
      await updateDoc(chatDocRef, sanitizeFirestoreData({ 
        unreadBySeller: false,
        updatedAt: new Date().toISOString()
      }));
    } catch (e) {
      console.log("Erro ao marcar lido ao selecionar chat:", e);
    }
  };

  const currentChat = chats.find(c => c.id === selectedChatId);
  const claimableChats = chats.filter(c => c.status === ChatStatus.NEW);
  const myActiveChats = chats.filter(c => c.status === ChatStatus.ACTIVE && c.sellerId === sellerUser.id);
  const unreadClientChats = myActiveChats.filter(c => c.unreadBySeller && c.lastMessageSender === 'client');
  const totalPendingAttention = claimableChats.length + unreadClientChats.length;

  const currentLogo = company?.logoUrl || '';
  const currentName = company?.name || 'Atendimento Online';

  return (
    <div className="w-full flex flex-col gap-6">
      
      {/* Top Banner Context Card */}
      <div className="bg-slate-900 border border-slate-800 text-white rounded-2xl p-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 relative overflow-hidden shrink-0 shadow-lg shadow-slate-900/10">
        
        {/* Hidden Avatar File Input */}
        <input 
          type="file" 
          ref={avatarInputRef} 
          accept="image/*" 
          className="hidden" 
          onChange={handleAvatarUpload} 
        />

        <div className="flex items-center gap-4 mr-auto">
          {/* Interactive Seller Avatar with Upload Trigger */}
          <div className="relative group shrink-0">
            <div className="w-14 h-14 rounded-2xl border-2 border-indigo-400/40 overflow-hidden bg-gradient-to-br from-indigo-900 to-slate-800 shadow-md flex items-center justify-center relative">
              {sellerAvatar ? (
                <img 
                  src={sellerAvatar} 
                  referrerPolicy="no-referrer" 
                  alt={sellerUser.name} 
                  className="w-full h-full object-cover" 
                />
              ) : (
                <div className="text-lg font-black text-indigo-200">
                  {sellerUser.name.slice(0, 2).toUpperCase()}
                </div>
              )}

              {/* Uploading indicator */}
              {isUploadingAvatar && (
                <div className="absolute inset-0 bg-black/70 flex items-center justify-center">
                  <Loader2 className="w-5 h-5 text-indigo-400 animate-spin" />
                </div>
              )}
            </div>

            {/* Change photo button trigger */}
            <button
              type="button"
              onClick={() => avatarInputRef.current?.click()}
              disabled={isUploadingAvatar}
              className="absolute -bottom-1.5 -right-1.5 p-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl shadow-md border-2 border-slate-900 transition-all cursor-pointer group-hover:scale-110"
              title="Clique para adicionar ou trocar sua foto de perfil (visível aos clientes)"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
          </div>

          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-indigo-400 font-extrabold text-[10px] tracking-wider uppercase bg-indigo-950/50 border border-indigo-800/10 px-2.5 py-0.5 rounded-full inline-block">
                VENDEDOR ONLINE
              </span>
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                className="text-[11px] text-indigo-300 hover:text-white underline cursor-pointer font-medium"
              >
                {sellerAvatar ? '📷 Trocar Foto' : '📷 Adicionar Minha Foto'}
              </button>
            </div>
            <h2 className="text-xl font-bold tracking-tight text-white mt-0.5">{sellerUser.name}</h2>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              {currentLogo ? (
                <img
                  src={currentLogo}
                  referrerPolicy="no-referrer"
                  alt={currentName}
                  className="w-5 h-5 rounded-md object-cover border border-white/20 shrink-0"
                />
              ) : null}
              <p className="text-xs font-semibold text-slate-200">{currentName}</p>
              <span className="text-xs text-slate-500 hidden sm:inline">• Foto de perfil visível no chat dos clientes</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Audio Alarm Controller (Click to test/unmute) */}
          <button
            onClick={toggleSound}
            className={`text-xs font-semibold px-3.5 py-1.5 rounded-xl flex items-center gap-2 transition-all cursor-pointer ${
              soundMuted 
                ? 'bg-rose-950/40 hover:bg-rose-950/60 border border-rose-900/30 text-rose-400 animate-pulse' 
                : 'bg-emerald-950/40 hover:bg-emerald-950/60 border border-emerald-900/30 text-emerald-400'
            }`}
            title={soundMuted ? 'Clique para Ativar Alarme Sonoro' : 'Clique para Silenciar Alarme Sonoro'}
          >
            {soundMuted ? (
              <>
                <VolumeX className="w-4 h-4 shrink-0 text-rose-400" />
                <span>Campainha Silenciada (Ativar Som 🔊)</span>
              </>
            ) : (
              <>
                <Volume2 className="w-4 h-4 shrink-0 text-emerald-400" />
                <span>Campainha Ativada (Som Ativo)</span>
              </>
            )}
          </button>

          {/* Per-store Ringtone Selector */}
          <button
            type="button"
            onClick={() => setIsSoundPickerOpen(true)}
            className="text-xs font-semibold px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition-all cursor-pointer bg-slate-800 hover:bg-slate-700/80 border border-slate-700 text-indigo-300 whitespace-nowrap"
            title="Escolher efeito sonoro exclusivo desta loja"
          >
            <Music className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
            <span>Toque: {activeSoundMeta.name}</span>
          </button>

          {/* Audio Alarm Status Alert */}
          {alarmIsSounding && !soundMuted && (
            <div className="bg-amber-500/15 border border-amber-500/20 text-amber-500 text-xs px-3.5 py-1.5 rounded-xl flex items-center gap-2 animate-bounce">
              <Volume2 className="w-4 h-4 text-amber-400 rotate-12 shrink-0 animate-ping" />
              <span className="font-bold">Cliente Chamando! Atenda o suporte.</span>
            </div>
          )}

          {/* Optional Mobile Notification Permission Button (Only when not granted yet) */}
          {typeof window !== 'undefined' && 'Notification' in window && notifPermission !== 'granted' && (
            <button
              type="button"
              onClick={requestSellerNotifPermission}
              className="text-xs bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
              title="Ativar notificações insistentes na barra do celular"
            >
              <BellRing className="w-3.5 h-3.5" />
              <span>Alertas no Celular</span>
            </button>
          )}

          {/* Customer Support direct sharing link copier */}
          <button
            onClick={handleCopyLink}
            className="text-xs bg-slate-800 hover:bg-slate-700/80 border border-slate-700 font-semibold px-3 py-1.5 rounded-xl text-slate-200 flex items-center gap-1.5 transition-all text-left"
          >
            {isCopied ? (
              <>
                <Check className="w-3.5 h-3.5 text-green-500" />
                <span className="text-green-400">Link Copiado!</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Link dos Clientes</span>
              </>
            )}
          </button>

          {/* Internal Chat with Owner / Management Button */}
          <button
            type="button"
            onClick={() => {
              handleMarkNoticeAsRead('admin');
              setInternalChatTargetChannel('admin');
              setIsInternalChatOpen(true);
            }}
            className={`text-xs font-bold px-3.5 py-1.5 rounded-xl flex items-center gap-2 transition-all cursor-pointer shadow-sm ${
              unreadInternalMsgs > 0
                ? 'bg-indigo-600 hover:bg-indigo-500 text-white animate-pulse shadow-indigo-500/30'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
            }`}
            title="Abrir comunicação direta com o Proprietário / Gerência"
          >
            <MessageSquare className="w-3.5 h-3.5 text-indigo-400" />
            <span>Falar com Diretoria</span>
            {unreadInternalMsgs > 0 && (
              <span className="bg-rose-500 text-white text-[10px] font-extrabold px-1.5 py-0.5 rounded-full">
                {unreadInternalMsgs} {unreadInternalMsgs === 1 ? 'novo' : 'novos'}
              </span>
            )}
          </button>

          <button
            onClick={onLogout}
            className="text-xs bg-rose-950/20 hover:bg-rose-950/40 border border-rose-900/20 rounded-xl px-3.5 py-1.5 text-rose-400 flex items-center gap-1.5 font-bold transition-all"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sair</span>
          </button>
        </div>
      </div>

      {/* One-Tap Mobile Audio Unlock Prompt (shown only until activated once on this device) */}
      {crmAlarm.isMobile() && !soundMuted && !mobileSoundActivated && (
        <button
          type="button"
          onClick={() => {
            crmAlarm.unlock();
            crmAlarm.playTestBeep();
            crmAlarm.requestScreenWakeLock().catch(() => {});
            markMobileSoundActivated();
            if (claimableChats.length > 0) {
              crmAlarm.start();
            }
          }}
          className="w-full bg-amber-500 hover:bg-amber-400 active:scale-[0.99] text-slate-950 rounded-2xl p-3.5 px-4 flex items-center justify-between gap-3 shadow-lg shadow-amber-500/25 border-2 border-amber-300 cursor-pointer transition-all"
        >
          <div className="flex items-center gap-3 text-left">
            <div className="w-10 h-10 rounded-xl bg-slate-950/15 flex items-center justify-center shrink-0">
              <Volume2 className="w-5 h-5 text-slate-950 animate-bounce" />
            </div>
            <div>
              <p className="text-sm font-black leading-tight">Toque para ativar o som no celular</p>
              <p className="text-[11px] font-semibold text-slate-900/80 mt-0.5">
                Ative apenas uma vez neste aparelho — ficará salvo automaticamente.
              </p>
            </div>
          </div>
          <span className="text-xs font-black bg-slate-950 text-white px-3 py-1.5 rounded-xl shrink-0">
            Ativar
          </span>
        </button>
      )}

      {/* Avatar upload success notification */}
      {avatarSuccessMsg && (
        <div className="bg-emerald-600 text-white rounded-2xl p-3.5 px-4 flex items-center justify-between gap-3 shadow-lg shadow-emerald-600/20 text-xs font-semibold animate-fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-emerald-200 shrink-0" />
            <span>{avatarSuccessMsg}</span>
          </div>
          <button 
            type="button" 
            onClick={() => setAvatarSuccessMsg(null)} 
            className="p-1 hover:bg-white/20 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Active Sound Loop Alert Banner ONLY for NEW Unassigned Clients in Queue */}
      {alarmIsSounding && claimableChats.length > 0 && (
        <div className="bg-gradient-to-r from-rose-600 via-amber-600 to-rose-600 bg-[length:200%_auto] text-white rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-xl shadow-rose-600/30 border-2 border-rose-300 animate-pulse">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-white/20 flex items-center justify-center shrink-0 animate-bounce">
              <BellRing className="w-6 h-6 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] uppercase font-black px-2.5 py-0.5 rounded-full bg-white text-rose-700 tracking-wider">
                  Novo Chamado na Fila
                </span>
                <span className="text-xs font-bold text-rose-100 flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5 animate-ping" /> Chamando sem parar
                </span>
              </div>
              <p className="text-sm font-extrabold text-white mt-1">
                {claimableChats.length} novo(s) cliente(s) aguardando atendimento.
                <span className="text-xs font-normal text-rose-100 block sm:inline sm:ml-2">
                  (O alarme só para quando você assumir o chamado)
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto shrink-0 justify-end">
            <button
              type="button"
              onClick={() => handleClaimChat(claimableChats[0])}
              className="px-4 py-2 bg-white text-rose-700 hover:bg-rose-50 text-xs font-black rounded-xl transition-all shadow-md active:scale-95 cursor-pointer flex items-center gap-1.5"
            >
              <PhoneCall className="w-4 h-4" />
              <span>Atender Chamado Agora</span>
            </button>
            <button
              type="button"
              onClick={toggleSound}
              className="px-3 py-2 bg-black/30 hover:bg-black/40 text-white text-xs font-bold rounded-xl transition-all border border-white/20 flex items-center gap-1.5 cursor-pointer"
              title="Silenciar alarme temporariamente"
            >
              <VolumeX className="w-4 h-4" />
              <span>Silenciar</span>
            </button>
          </div>
        </div>
      )}

      {/* Calm Notification Banner for Replies from Clients ALREADY in Active Attendance with THIS Seller (No looping call alarm) */}
      {claimableChats.length === 0 && unreadClientChats.length > 0 && (
        <div className="bg-gradient-to-r from-sky-600 to-indigo-600 text-white rounded-2xl p-3.5 px-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-md shadow-indigo-600/20 border border-sky-400/50">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <MessageSquare className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] uppercase font-extrabold px-2 py-0.5 rounded-full bg-white text-indigo-700 tracking-wider">
                  Resposta no Seu Atendimento
                </span>
                <span className="text-[11px] text-sky-100 font-medium">
                  Em andamento exclusivo com você
                </span>
              </div>
              <p className="text-xs sm:text-sm font-bold text-white mt-0.5 truncate">
                {unreadClientChats.length === 1
                  ? `${unreadClientChats[0].clientName} respondeu: "${unreadClientChats[0].lastMessage}"`
                  : `${unreadClientChats.length} clientes em andamento responderam suas mensagens`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => handleSelectChat(unreadClientChats[0].id)}
            className="px-3.5 py-2 bg-white text-indigo-700 hover:bg-indigo-50 text-xs font-black rounded-xl transition-all shadow-sm active:scale-95 cursor-pointer flex items-center gap-1.5 shrink-0 self-end sm:self-center"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Ver Mensagem ({unreadClientChats[0].clientName})</span>
          </button>
        </div>
      )}

      {/* Internal Management Notice Banner (if there are unread messages) */}
      {unreadInternalMsgs > 0 && (
        <div 
          onClick={() => {
            handleMarkNoticeAsRead(internalChatTargetChannel);
            setIsInternalChatOpen(true);
          }}
          className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl p-4 flex items-center justify-between gap-4 cursor-pointer shadow-lg shadow-indigo-500/20 transition-all border border-indigo-500"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
              <Megaphone className="w-5 h-5 text-white animate-bounce" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[10px] uppercase font-extrabold px-2 py-0.5 rounded bg-white/20 text-white shrink-0">
                  Aviso da Diretoria / Gerência
                </span>
                <span className="text-xs font-bold text-indigo-100 shrink-0">
                  {unreadInternalMsgs} nova{unreadInternalMsgs > 1 ? 's' : ''} mensagem{unreadInternalMsgs > 1 ? 'ens' : ''}
                </span>
              </div>
              <p className="text-xs font-medium text-white mt-0.5 line-clamp-1 break-words">
                {lastAdminNotice || 'Você possui nova mensagem da diretoria. Clique para responder.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button 
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleMarkNoticeAsRead(internalChatTargetChannel);
                setIsInternalChatOpen(true);
              }}
              className="px-3.5 py-1.5 bg-white text-indigo-700 hover:bg-indigo-50 text-xs font-bold rounded-xl shrink-0 transition-colors shadow-sm cursor-pointer"
            >
              Responder Agora 💬
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleMarkNoticeAsRead();
              }}
              className="p-1.5 text-white/80 hover:text-white hover:bg-white/20 rounded-xl transition-colors cursor-pointer shrink-0"
              title="Dispensar aviso e marcar como lido"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main Grid: Left sidebar directories vs Right active conversation chat feed */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        
        {/* Sidebar directory lists (Lg: col-span-4) */}
        <div className="lg:col-span-4 flex flex-col gap-6" id="seller-directories">
          
          {/* 1. Queue waiting list chamados */}
          <div className="bg-white border border-slate-100 rounded-2xl shadow-xl p-4 flex flex-col">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <span className="h-2 w-2 bg-amber-500 rounded-full animate-ping"></span>
                <span>Chamados Aguardando ({claimableChats.length})</span>
              </h3>
            </div>

            {claimableChats.length === 0 ? (
              <div className="text-center py-6 border border-dashed border-slate-100 rounded-xl text-slate-400 text-xs">
                Nenhum novo cliente na fila agora.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[220px] overflow-y-auto">
                {claimableChats.map((c) => (
                  <div key={c.id} className="p-3 border border-indigo-100 bg-indigo-50/20 rounded-xl flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-800 truncate flex items-center gap-1.5 flex-wrap">
                        <span>{c.clientName}</span>
                        {(c.chosenVoice || c.locutor) && (
                          <span className="text-[10px] bg-purple-100 text-purple-800 px-1.5 py-0.2 rounded font-bold border border-purple-200">
                            🎙️ {c.chosenVoice || c.locutor}
                          </span>
                        )}
                      </p>
                      <p className="text-[10px] text-slate-400 truncate mt-0.5">{c.lastMessage}</p>
                      {(c.lastMessageAt || c.createdAt) && (
                        <p className="text-[9px] text-indigo-500 font-mono mt-0.5 flex items-center gap-1">
                          <Clock className="w-2.5 h-2.5 shrink-0 opacity-70" />
                          <span>{formatMessageDateTime(c.lastMessageAt || c.createdAt)}</span>
                        </p>
                      )}
                    </div>
                    <button
                      onClick={() => handleClaimChat(c)}
                      className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-indigo-100 shrink-0 cursor-pointer"
                    >
                      Atender
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 2. My Active conversations list directory */}
          <div className="bg-white border border-slate-100 rounded-2xl shadow-xl p-4 flex flex-col grow shrink-0 min-h-[300px]">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 mb-3">
              <CheckSquare className="w-3.5 h-3.5 text-slate-400" />
              <span>Meus Atendimentos Ativos ({myActiveChats.length})</span>
            </h3>

            {myActiveChats.length === 0 ? (
              <div className="text-center py-12 border border-dashed border-slate-100 rounded-xl text-slate-400 text-xs grow flex flex-col justify-center">
                Você não possui nenhum chat ativo no momento. Aceite chamados da lista acima para começar!
              </div>
            ) : (
              <div className="space-y-2.5 overflow-y-auto grow max-h-[350px]">
                {myActiveChats.map((c) => {
                  const isActiveTab = c.id === selectedChatId;
                  const hasUnreadClientMsg = c.unreadBySeller && c.lastMessageSender === 'client';
                  return (
                    <button
                      key={c.id}
                      onClick={() => handleSelectChat(c.id)}
                      className={`w-full text-left p-3.5 rounded-xl border flex items-center justify-between gap-4 transition-all relative cursor-pointer ${
                        isActiveTab
                          ? 'border-indigo-500 bg-indigo-50/30'
                          : hasUnreadClientMsg
                          ? 'border-rose-300 bg-rose-50/50 hover:bg-rose-50'
                          : 'border-slate-100 hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`font-bold text-sm truncate ${hasUnreadClientMsg ? 'text-rose-900' : 'text-slate-800'}`}>
                            {c.clientName}
                          </span>
                          {(c.chosenVoice || c.locutor) && (
                            <span className="text-[10px] bg-purple-100 text-purple-800 px-1.5 py-0.2 rounded font-bold border border-purple-200">
                              🎙️ {c.chosenVoice || c.locutor}
                            </span>
                          )}
                          {c.clientPhone && (
                            <span className="text-[10px] text-slate-400 shrink-0">({c.clientPhone})</span>
                          )}
                        </div>
                        <p className={`text-xs truncate mt-0.5 ${hasUnreadClientMsg ? 'text-rose-700 font-semibold' : 'text-slate-500'}`}>
                          {c.lastMessage || 'Nenhuma conversa ainda...'}
                        </p>
                        {(c.lastMessageAt || c.createdAt) && (
                          <p className="text-[9px] text-slate-400 font-mono mt-0.5 flex items-center gap-1">
                            <Clock className="w-2.5 h-2.5 shrink-0 opacity-70" />
                            <span>{formatMessageDateTime(c.lastMessageAt || c.createdAt)}</span>
                          </p>
                        )}
                      </div>

                      {/* Red notification badge for unread client messages */}
                      {hasUnreadClientMsg ? (
                        <div className="flex items-center gap-1 bg-rose-600 text-white text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 animate-bounce shadow-sm">
                          <BellRing className="w-2.5 h-2.5" />
                          <span>Nova Msg</span>
                        </div>
                      ) : c.unreadBySeller ? (
                        <div className="w-2.5 h-2.5 rounded-full bg-rose-500 shrink-0"></div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

        </div>

        {/* Selected Chat Box Feed console (Lg: col-span-8) */}
        <div className="lg:col-span-8 bg-white border border-slate-100 rounded-2xl shadow-xl flex flex-col h-[calc(100dvh-160px)] min-h-[480px] lg:h-[600px] overflow-hidden">
          
          {selectedChatId ? (
            <div className="flex flex-col h-full grow shrink-0 min-h-0">
              
              {/* Active Conversation header */}
              <div className="bg-slate-50 px-3.5 py-3 sm:px-5 sm:py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-bold text-slate-800 text-sm sm:text-base truncate">{currentChat?.clientName}</h3>
                    {(currentChat?.chosenVoice || currentChat?.locutor) && (
                      <span className="text-[11px] sm:text-xs bg-purple-100 text-purple-800 border border-purple-200 px-2 py-0.5 rounded-lg font-bold flex items-center gap-1">
                        <Mic className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-purple-600" />
                        <span>Locutor: {currentChat.chosenVoice || currentChat.locutor}</span>
                      </span>
                    )}
                    {currentChat?.clientPhone && (
                      <span className="text-[11px] sm:text-xs bg-slate-200 text-slate-600 px-2 py-0.5 rounded-md font-mono">{currentChat.clientPhone}</span>
                    )}
                  </div>
                  <p className="text-[11px] sm:text-xs text-slate-400 mt-0.5">Tempo real • Conversando com você</p>
                </div>

                <div className="flex items-center gap-2 flex-wrap shrink-0">
                  {(() => {
                    const digits = (currentChat?.clientPhone || '').replace(/\D/g, '');
                    if (!currentChat || digits.length < 8) return null;
                    const waPhone = digits.startsWith('55') && digits.length >= 12 ? digits : `55${digits}`;
                    const slug = (company?.slug || (companyId === 'atendepro_default' ? '' : companyId.replace(/^company_/, ''))).toLowerCase().replace(/[^a-z0-9_-]/g, '');
                    const directChatUrl = slug
                      ? `${window.location.origin}/app/${slug}/client/?chat=${encodeURIComponent(currentChat.id)}`
                      : `${window.location.origin}/?view=client&chat=${encodeURIComponent(currentChat.id)}`;
                    const hasUnlocked = selectedChatMessages.some(m => m.downloadUnlocked);
                    const hasMedia = selectedChatMessages.some(m => m.audioUrl || m.videoUrl);
                    const studioLabel = company?.name || 'nossa equipe';
                    const isStudio = isBossaStudioCompany(company, companyId);
                    const waText = hasUnlocked
                      ? `Olá ${currentChat.clientName}! Seu material em alta qualidade da ${studioLabel} já foi LIBERADO para download no nosso atendimento ao vivo. Acesse aqui: ${directChatUrl}`
                      : hasMedia
                      ? isStudio
                        ? `Olá ${currentChat.clientName}! Acabamos de enviar sua prévia no atendimento ao vivo da ${studioLabel}. Ouça e confira por aqui: ${directChatUrl}`
                        : `Olá ${currentChat.clientName}! Acabamos de enviar uma mídia no atendimento ao vivo da ${studioLabel}. Confira por aqui: ${directChatUrl}`
                      : `Olá ${currentChat.clientName}! Estamos te aguardando no atendimento ao vivo da ${studioLabel}. Continue sua conversa aqui: ${directChatUrl}`;
                    const waHref = `https://wa.me/${waPhone}?text=${encodeURIComponent(waText)}`;
                    return (
                      <a
                        href={waHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] sm:text-xs bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1.5 sm:px-3.5 sm:py-2 rounded-xl font-bold flex items-center gap-1.5 transition-colors shadow-sm"
                        title="Abrir WhatsApp do cliente já com o link direto deste atendimento"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>Chamar no WhatsApp</span>
                      </a>
                    );
                  })()}

                  <button
                    onClick={handleCloseChat}
                    className="text-[11px] sm:text-xs bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 px-2.5 py-1.5 sm:px-4 sm:py-2 rounded-xl font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <ShieldClose className="w-3.5 h-3.5" />
                    <span className="hidden xs:inline sm:inline">Concluir Chamado</span>
                    <span className="xs:hidden sm:hidden">Concluir</span>
                  </button>
                </div>
              </div>

              {/* Messages Body */}
              <div ref={sellerMessagesContainerRef} className="grow overflow-y-auto p-3 sm:p-5 space-y-3.5 sm:space-y-4" id="messages-panel">
                {selectedChatMessages.map((m) => {
                  const isSystem = m.senderName === 'Sistema';
                  const isSeller = m.senderType === 'seller';
                  const hasImage = !!m.imageUrl;
                  const hasAudio = !!m.audioUrl;
                  const hasVideo = !!m.videoUrl;
                  
                  if (isSystem) {
                    return (
                      <div key={m.id} className="text-center py-1 text-slate-400 font-mono text-[10px] flex items-center justify-center gap-1.5">
                        <span>{m.text}</span>
                        {m.createdAt && (
                          <span className="text-slate-500 font-normal">
                            ({formatMessageDateTime(m.createdAt)})
                          </span>
                        )}
                      </div>
                    );
                  }

                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col ${isSeller ? 'items-end' : 'items-start'} animate-fade-in`}
                    >
                      <span className="text-[10px] text-slate-400 px-2 mb-0.5 font-bold uppercase tracking-wider">
                        {isSeller ? 'Você' : m.senderName}
                      </span>
                      <div
                        className={`max-w-[85%] rounded-2xl text-sm leading-relaxed overflow-hidden ${
                          isSeller
                            ? 'bg-slate-800 text-slate-100 rounded-tr-none border border-slate-800 shadow-md shadow-slate-100'
                            : 'bg-indigo-50 text-slate-900 rounded-tl-none border border-indigo-100 shadow-sm'
                        } ${hasImage ? 'p-2' : hasAudio ? 'p-1.5' : 'px-4 py-2.5'}`}
                      >
                        {hasImage && (
                          <div className="space-y-1.5">
                            <button
                              type="button"
                              onClick={() => setPreviewImageUrl(m.imageUrl || null)}
                              className="block overflow-hidden rounded-xl bg-black/10 relative group cursor-pointer"
                              title="Clique para ampliar a imagem"
                            >
                              <img
                                src={m.imageUrl}
                                alt="Imagem enviada"
                                referrerPolicy="no-referrer"
                                className="w-full max-h-64 object-cover rounded-xl transition-transform group-hover:scale-102"
                              />
                              <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-semibold gap-1">
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Ampliar</span>
                              </div>
                            </button>
                            {m.text && m.text !== '📷 Foto enviada' && m.text !== '📷 Foto' && m.text !== '📷 Foto do produto enviada' && (
                              <p className="px-2 py-1 text-xs">{m.text}</p>
                            )}
                          </div>
                        )}

                        {hasAudio && (
                          <div className="space-y-1">
                            <AudioMessagePlayer
                              audioUrl={m.audioUrl!}
                              duration={m.audioDuration}
                              isMe={isSeller}
                              canDelete={true}
                              onDelete={() => handleDeleteProjectFromDatabase(m.id, m.deliveryId, m.audioUrl)}
                              isStudioDelivery={Boolean(m.deliveryId || m.downloadUnlocked || (isBossaStudioCompany(company, companyId) && m.isStudioDelivery !== false))}
                              downloadUnlocked={Boolean(m.downloadUnlocked)}
                              title={m.text !== '🎤 Mensagem de Voz' ? m.text : undefined}
                              canUnlock={Boolean(isSeller && !m.downloadUnlocked)}
                              onUnlock={() => handleUnlockStudioMessage(m.id, m.deliveryId, 'audio')}
                              downloadUrl={m.downloadUnlocked ? m.audioUrl : null}
                              fileName={m.fileName || (isBossaStudioCompany(company, companyId) ? 'Audio_Final_Bossa.mp3' : 'Audio_Atendimento.mp3')}
                            />
                            {/* Botão de Excluir Projeto do Turso para não acumular lixo */}
                            {isSeller && Boolean(m.deliveryId || (isBossaStudioCompany(company, companyId) && m.isStudioDelivery !== false)) && (
                              <div className="flex items-center justify-between pt-1">
                                {m.downloadUnlocked ? (
                                  <span className="text-[10px] text-emerald-400 font-semibold flex items-center gap-1">
                                    <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                    <span>Projeto Concluído & Pago</span>
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-amber-400 font-semibold flex items-center gap-1">
                                    <Lock className="w-3 h-3 text-amber-400" />
                                    <span>Aguardando Pagamento</span>
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleDeleteProjectFromDatabase(m.id, m.deliveryId, m.audioUrl)}
                                  className="text-[10px] text-slate-300 hover:text-rose-400 bg-slate-900/60 hover:bg-rose-950/60 border border-slate-700 hover:border-rose-800/80 px-2 py-0.5 rounded-md flex items-center gap-1 transition-colors cursor-pointer"
                                  title="Excluir este projeto do banco de dados Turso para não acumular lixo"
                                >
                                  <Trash2 className="w-3 h-3 text-rose-400" />
                                  <span>Excluir do Turso</span>
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        {hasVideo && (
                          <div className="space-y-2 min-w-[260px] max-w-sm">
                            <div className="rounded-xl overflow-hidden bg-black/60 relative border border-slate-700">
                              <ResolvedVideoPlayer
                                src={m.videoUrl!}
                                className="w-full max-h-64 object-contain rounded-xl"
                              />
                            </div>
                            
                            {m.text && (
                              <p className="text-xs font-semibold px-1">{m.text}</p>
                            )}

                            {/* STUDIO EXCLUSIVE: Prévia / Liberação de Vídeo */}
                            {Boolean(m.deliveryId || m.downloadUnlocked || (isBossaStudioCompany(company, companyId) && m.isStudioDelivery !== false)) && (
                              <div className="pt-1.5 border-t border-slate-700/60">
                                {m.downloadUnlocked ? (
                                  <div className="bg-emerald-950/80 border border-emerald-700/80 rounded-xl p-2.5 flex flex-col gap-2">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5 truncate">
                                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                                        <span className="text-xs font-bold text-emerald-200 truncate">Vídeo Aprovado & Pago</span>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => downloadMediaFile(m.videoUrl!, m.fileName || 'Video_Final_Bossa.mp4')}
                                        className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
                                        title="Baixar vídeo no computador"
                                      >
                                        <Download className="w-3.5 h-3.5" />
                                        <span>Baixar</span>
                                      </button>
                                    </div>
                                    {isSeller && (
                                      <div className="flex justify-end pt-1 border-t border-emerald-800/40">
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteProjectFromDatabase(m.id, m.deliveryId, m.videoUrl)}
                                          className="text-[10px] text-slate-300 hover:text-rose-400 bg-slate-900/60 hover:bg-rose-950/60 border border-slate-700 hover:border-rose-800/80 px-2 py-0.5 rounded-md flex items-center gap-1 transition-colors cursor-pointer"
                                          title="Excluir este vídeo do banco de dados Turso para não acumular lixo"
                                        >
                                          <Trash2 className="w-3 h-3 text-rose-400" />
                                          <span>Excluir do Turso</span>
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <div className="bg-amber-950/80 border border-amber-800/80 rounded-xl p-2.5 flex flex-col gap-2">
                                    <div className="flex items-center gap-2">
                                      <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                      <p className="text-xs text-amber-200">
                                        Prévia de Vídeo (Download bloqueado até pagamento)
                                      </p>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 pt-1">
                                      <button
                                        type="button"
                                        onClick={() => handleUnlockStudioMessage(m.id, m.deliveryId, 'video')}
                                        className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                                      >
                                        <Unlock className="w-3.5 h-3.5" />
                                        <span>Liberar Download do Vídeo</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteProjectFromDatabase(m.id, m.deliveryId, m.videoUrl)}
                                        className="text-[10px] text-slate-400 hover:text-rose-400 flex items-center gap-1 transition-colors cursor-pointer"
                                        title="Excluir do Turso para não acumular lixo"
                                      >
                                        <Trash2 className="w-3 h-3 text-rose-400" />
                                        <span>Excluir</span>
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {!hasImage && !hasAudio && !hasVideo && m.text}

                        {/* Date and Time */}
                        {m.createdAt && (
                          <div
                            className={`text-[10px] mt-1.5 flex items-center gap-1 font-mono select-none ${
                              isSeller ? 'text-slate-400 justify-end' : 'text-slate-500 justify-end'
                            }`}
                          >
                            <Clock className="w-3 h-3 opacity-75 shrink-0" />
                            <span>{formatMessageDateTime(m.createdAt)}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Upload error banner */}
              {uploadError && (
                <div className="bg-rose-50 border-t border-rose-200 text-rose-800 text-xs px-4 py-2 flex items-center justify-between">
                  <span>⚠️ {uploadError}</span>
                  <button onClick={() => setUploadError(null)} className="text-rose-500 hover:text-rose-700 font-bold">
                    Dispensar
                  </button>
                </div>
              )}

              {/* Quick Template Answers and Field response inputs */}
              <div className="p-2.5 sm:p-4 bg-slate-50 border-t border-slate-200 shrink-0 space-y-2.5">
                
                {/* Scrollable replies badges */}
                <div className="flex items-center gap-2 overflow-x-auto text-[11px] py-1 border-b border-slate-200 pb-2">
                  <span className="text-slate-400 font-bold uppercase tracking-wider shrink-0 flex items-center gap-1">
                    <Sparkles className="w-3 h-3 text-indigo-500" />
                    <span>Atalhos Rápidos:</span>
                  </span>
                  {replies.map((rep, idx) => (
                    <button
                      key={idx}
                      onClick={() => handleSendResponse(null as any, rep)}
                      className="shrink-0 bg-white border border-slate-200 hover:border-indigo-500 hover:bg-indigo-50/20 text-slate-600 px-3 py-1.5 rounded-lg transition-all cursor-pointer"
                    >
                      {rep.slice(0, 30)}...
                    </button>
                  ))}
                </div>

                {/* Hidden File Input for ImgBB Upload */}
                <input
                  type="file"
                  ref={imageInputRef}
                  accept="image/*"
                  className="hidden"
                  onChange={handleImageUpload}
                  disabled={isUploadingImage || isUploadingAudio}
                />

                {/* Hidden File Input for Audio File Upload */}
                <input
                  type="file"
                  ref={audioFileInputRef}
                  accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.weba,.flac"
                  className="hidden"
                  onChange={handleAudioFileInput}
                  disabled={isUploadingImage || isUploadingAudio}
                />

                {/* Hidden File Input for Video File Upload */}
                <input
                  type="file"
                  ref={videoFileInputRef}
                  accept="video/*,.mp4,.webm,.mov,.mkv,.avi"
                  className="hidden"
                  onChange={handleVideoFileInput}
                  disabled={isUploadingImage || isUploadingAudio || isUploadingVideo}
                />

                {/* Voice recording bar */}
                {isRecording ? (
                  <div className="flex items-center gap-2 bg-rose-50 border border-rose-200 p-2.5 rounded-2xl shadow-sm animate-fade-in">
                    <div className="flex items-center gap-2 grow px-2">
                      <span className="w-3 h-3 rounded-full bg-rose-600 animate-ping shrink-0" />
                      <span className="text-xs font-bold text-rose-700 font-mono flex items-center gap-1.5">
                        <Mic className="w-4 h-4 text-rose-600 animate-pulse" />
                        <span>Gravando resposta de voz: {formattedTime}</span>
                      </span>
                    </div>

                    {/* Cancel audio */}
                    <button
                      type="button"
                      onClick={cancelRecording}
                      title="Descartar áudio"
                      className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-100 rounded-xl transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>

                    {/* Send recorded audio */}
                    <button
                      type="button"
                      onClick={handleFinishAndSendAudio}
                      disabled={isUploadingAudio}
                      title="Concluir e enviar áudio"
                      className="px-4 py-2 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white rounded-xl shadow-md shadow-rose-200 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                    >
                      {isUploadingAudio ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <>
                          <Send className="w-3.5 h-3.5" />
                          <span>Enviar Áudio</span>
                        </>
                      )}
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleSendResponse} className="flex flex-col gap-2">
                    {/* Row 1: Full-width responsive typing field + Send button (readable on small phones) */}
                    <div className="flex items-end gap-2 w-full">
                      <textarea
                        rows={2}
                        required
                        value={currentResponse}
                        onChange={(e) => setCurrentResponse(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            if (currentResponse.trim()) {
                              handleSendResponse(e as any);
                            }
                          }
                        }}
                        placeholder={
                          isUploadingImage 
                            ? "Enviando imagem..." 
                            : isUploadingAudio 
                            ? "Enviando áudio..." 
                            : isUploadingVideo
                            ? "Enviando vídeo ao estúdio..."
                            : "Escreva sua resposta de atendimento..."
                        }
                        className="w-full min-w-0 flex-1 py-2 px-3.5 text-base sm:text-sm text-slate-800 bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 resize-none leading-snug"
                      />

                      <button
                        type="submit"
                        disabled={isUploadingImage || isUploadingAudio || isUploadingVideo}
                        title="Enviar resposta"
                        className="h-[46px] px-3.5 sm:px-4 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl shadow-md shadow-indigo-100 transition-colors flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50 font-bold text-xs"
                      >
                        <Send className="w-4 h-4" />
                        <span className="hidden sm:inline">Enviar</span>
                      </button>
                    </div>

                    {/* Row 2: Media upload & recording buttons neatly arranged without squeezing the text box */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        disabled={isUploadingImage || isUploadingAudio}
                        onClick={() => imageInputRef.current?.click()}
                        title="Enviar foto do produto (hospedada no ImgBB)"
                        className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 active:bg-indigo-100 rounded-xl transition-all flex items-center gap-1.5 shrink-0 border border-slate-200 bg-white cursor-pointer disabled:opacity-50"
                      >
                        {isUploadingImage ? (
                          <Loader2 className="w-4 h-4 text-indigo-600 animate-spin" />
                        ) : (
                          <Camera className="w-4 h-4 text-indigo-600" />
                        )}
                        <span>Foto</span>
                      </button>

                      <button
                        type="button"
                        disabled={isUploadingImage || isUploadingAudio}
                        onClick={startRecording}
                        title="Gravar resposta em áudio no microfone"
                        className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-rose-600 hover:bg-rose-50 active:bg-rose-100 rounded-xl transition-all flex items-center gap-1.5 shrink-0 border border-slate-200 bg-white cursor-pointer disabled:opacity-50"
                      >
                        <Mic className="w-4 h-4 text-rose-500" />
                        <span>Voz</span>
                      </button>

                      <button
                        type="button"
                        disabled={isUploadingImage || isUploadingAudio || isUploadingVideo}
                        onClick={() => audioFileInputRef.current?.click()}
                        title="Enviar arquivo de áudio ou MP3 do computador"
                        className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-purple-600 hover:bg-purple-50 active:bg-purple-100 rounded-xl transition-all flex items-center gap-1.5 shrink-0 border border-slate-200 bg-white cursor-pointer disabled:opacity-50"
                      >
                        <Music className="w-4 h-4 text-purple-600" />
                        <span>MP3 / Áudio</span>
                      </button>

                      <button
                        type="button"
                        disabled={isUploadingImage || isUploadingAudio || isUploadingVideo}
                        onClick={() => videoFileInputRef.current?.click()}
                        title="Enviar arquivo de vídeo (MP4 / WEBM) do computador"
                        className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-cyan-600 hover:bg-cyan-50 active:bg-cyan-100 rounded-xl transition-all flex items-center gap-1.5 shrink-0 border border-slate-200 bg-white cursor-pointer disabled:opacity-50"
                      >
                        <Video className="w-4 h-4 text-cyan-600" />
                        <span>Vídeo</span>
                      </button>
                    </div>
                  </form>
                )}

                {isBossaStudioCompany(company, companyId) && (
                  <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800">
                    <span className="flex items-center gap-1.5 font-bold">
                      <Disc className="w-3.5 h-3.5 text-amber-600 animate-spin" style={{ animationDuration: '4s' }} />
                      <span>Modo Produtora Ativo (Banco Turso bossa)</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full font-semibold hidden sm:inline">
                        🔒 Áudios/Vídeos enviados ficam em Prévia até pagamento
                      </span>
                      {/* Botão de Excluir / Limpar Projetos Antigos do Turso */}
                      <button
                        type="button"
                        onClick={handleCleanupAllCompletedTursoProjects}
                        className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[10px] font-bold flex items-center gap-1 transition-colors cursor-pointer shadow-xs"
                        title="Exclui do banco de dados Turso os arquivos de projetos já concluídos para não acumular espaço"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Limpar Projetos Concluídos do Turso</span>
                      </button>
                    </div>
                  </div>
                )}

                {isUploadingVideo && (
                  <p className="text-[11px] text-cyan-600 font-medium flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>Enviando vídeo para a prévia... Aguarde.</span>
                  </p>
                )}

                {isUploadingAudio && (
                  <p className="text-[11px] text-indigo-600 font-medium flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>Processando e enviando áudio... Aguarde.</span>
                  </p>
                )}

                {isUploadingImage && (
                  <p className="text-[11px] text-indigo-600 font-medium flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>Hospedando foto no ImgBB... Aguarde.</span>
                  </p>
                )}
              </div>

            </div>
          ) : (
            <div className="grow flex flex-col items-center justify-center text-center p-8 select-none">
              <div className="w-16 h-16 rounded-3xl bg-slate-50 flex items-center justify-center mb-4 text-slate-400 border border-slate-100">
                <MessageSquare className="w-8 h-8" />
              </div>
              <h4 className="font-extrabold text-slate-800 text-lg leading-tight">Nenhum Atendimento Selecionado</h4>
              <p className="text-slate-400 text-xs max-w-sm mt-1">
                Escolha uma das abas ao lado para carregar o histórico de chamados em tempo real ou assuma um novo atendente na fila!
              </p>
            </div>
          )}

        </div>

      </div>

      {/* Modal Visualizador de Imagem Ampliada */}
      {previewImageUrl && (
        <div 
          className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          onClick={() => setPreviewImageUrl(null)}
        >
          <div 
            className="relative max-w-3xl max-h-[90vh] bg-slate-900 rounded-2xl overflow-hidden shadow-2xl flex flex-col items-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full p-3 bg-slate-950 flex items-center justify-between text-white text-xs border-b border-slate-800">
              <span className="font-semibold flex items-center gap-1.5">
                <ImageIcon className="w-4 h-4 text-indigo-400" />
                <span>Visualização da Imagem</span>
              </span>
              <div className="flex items-center gap-2">
                <a
                  href={previewImageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-300 hover:text-white transition-colors"
                  title="Abrir no navegador"
                >
                  <ExternalLink className="w-4 h-4" />
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewImageUrl(null)}
                  className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-300 hover:text-white transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-2 flex items-center justify-center bg-black/50 overflow-auto max-h-[80vh]">
              <img
                src={previewImageUrl}
                alt="Foto em tela cheia"
                referrerPolicy="no-referrer"
                className="max-h-[75vh] max-w-full object-contain rounded-lg shadow-lg"
              />
            </div>
          </div>
        </div>
      )}

      {/* Modal / Dialog de Comunicação Direta com o Proprietário / Diretoria */}
      {isInternalChatOpen && (
        <div 
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          onClick={() => setIsInternalChatOpen(false)}
        >
          <div 
            className="relative max-w-4xl w-full max-h-[95vh] rounded-2xl overflow-hidden shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <InternalTeamChat
              companyId={companyId}
              currentUser={{ ...sellerUser, avatarUrl: sellerAvatar || sellerUser.avatarUrl }}
              sellers={companySellers.filter(u => u.role === 'seller')}
              company={company}
              targetSellerId={internalChatTargetChannel}
              onClose={() => setIsInternalChatOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Modal de Escolha de Efeito Sonoro / Toque por Loja */}
      {isSoundPickerOpen && (
        <div
          className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          onClick={() => setIsSoundPickerOpen(false)}
        >
          <div
            className="relative max-w-md w-full bg-slate-900 border border-slate-700/80 rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
              <div>
                <h3 className="text-sm font-black text-white flex items-center gap-2">
                  <Music className="w-4 h-4 text-indigo-400" />
                  <span>Som desta loja</span>
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {company?.name || 'Esta loja'} — salvo só para ela neste aparelho.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsSoundPickerOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-2 max-h-[65vh] overflow-y-auto">
              {SOUND_PROFILES.map((profile) => {
                const isSelected = selectedSoundProfile === profile.id;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    onClick={() => handleSelectSoundProfile(profile.id)}
                    className={`w-full text-left px-3.5 py-3 rounded-xl border transition-all flex items-center justify-between gap-3 cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600/20 border-indigo-500 text-white shadow-sm shadow-indigo-500/20'
                        : 'bg-slate-800/60 border-slate-700/60 text-slate-200 hover:bg-slate-800 hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          isSelected ? 'bg-indigo-500 text-white' : 'bg-slate-700 text-slate-300'
                        }`}
                      >
                        {isSelected ? <Check className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold truncate">{profile.name}</p>
                        <p className="text-[11px] text-slate-400 truncate">{profile.description}</p>
                      </div>
                    </div>
                    <span
                      className={`text-[11px] font-bold px-2.5 py-1 rounded-lg shrink-0 ${
                        isSelected
                          ? 'bg-indigo-500/30 text-indigo-200'
                          : 'bg-slate-700/80 text-slate-300'
                      }`}
                    >
                      Ouvir
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setIsSoundPickerOpen(false)}
                className="text-xs font-bold px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer"
              >
                Pronto
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
