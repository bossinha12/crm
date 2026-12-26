import React, { useState, useEffect, useRef, useMemo } from 'react';
import { doc, setDoc, collection, onSnapshot, query, orderBy, addDoc, updateDoc, getDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, sanitizeFirestoreData } from '../lib/firebase';
import { uploadToImgBB } from '../lib/imgbb';
import { uploadAudio } from '../lib/audioUpload';
import { useAudioRecorder } from '../lib/useAudioRecorder';
import AudioMessagePlayer from './AudioMessagePlayer';
import ResolvedVideoPlayer from './ResolvedVideoPlayer';
import { Chat, Message, ChatStatus, Lead, Company } from '../types';
import { 
  Send, MessageSquare, Phone, User, CheckCheck, Landmark, RefreshCw, 
  XCircle, Image as ImageIcon, Camera, Loader2, ExternalLink, X, ShieldCheck,
  Clock, Bell, BellRing, BellOff, Calendar, CheckCircle2, Sparkles, AlertCircle,
  Mic, Trash2, Music, Lock, Unlock, Download, Video
} from 'lucide-react';
import { formatMessageDateTime } from '../lib/formatters';
import { crmAlarm } from '../lib/audio';
import { sendPwaPushNotification } from '../lib/notifications';
import { checkOperatingHours, OperatingHoursStatus } from '../lib/operatingHours';
import { isBossaStudioCompany, downloadMediaFile } from '../lib/studioService';

interface ClientWidgetProps {
  companyId: string;
  companyName: string;
  companyLogo?: string;
  company?: Company | null;
  onGoBack?: () => void;
}

export default function ClientWidget({ companyId, companyName, companyLogo, company, onGoBack }: ClientWidgetProps) {
  const effectiveCompanyName = (company?.name?.trim() || companyName || 'Atendimento Online').trim();
  const effectiveCompanyLogo = (companyLogo?.trim() || company?.logoUrl?.trim() || '').trim();
  const isStudioCompany = useMemo(() => isBossaStudioCompany(company, companyId), [company, companyId]);
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setLogoFailed(false);
  }, [effectiveCompanyLogo]);

  useEffect(() => {
    crmAlarm.setCompanyContext(company?.slug || companyId);
  }, [company?.slug, companyId]);

  const [chatId, setChatId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlChatId = params.get('chat') || params.get('chatId');
      if (urlChatId && urlChatId.trim()) {
        const cleanId = urlChatId.trim();
        localStorage.setItem(`atendepro_client_chat_id_${companyId}`, cleanId);
        return cleanId;
      }
    }
    return localStorage.getItem(`atendepro_client_chat_id_${companyId}`);
  });
  const [activeChat, setActiveChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Web Notification State
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'default';
  });
  const [showNotificationPrompt, setShowNotificationPrompt] = useState<boolean>(() => {
    return localStorage.getItem('atendepro_notif_prompt_dismissed') !== 'true';
  });
  const [testNotifSent, setTestNotifSent] = useState(false);
  const [incomingAlert, setIncomingAlert] = useState<{
    id: string;
    type: 'audio' | 'video' | 'unlock' | 'message';
    title: string;
    subtitle: string;
    senderName: string;
  } | null>(null);

  // Live Operating Hours calculation
  const operatingStatus = useMemo(() => {
    return checkOperatingHours(company?.operatingHours);
  }, [company?.operatingHours]);

  const seenMessageIdsRef = useRef<Set<string> | null>(null);
  const prevUnlockedIdsRef = useRef<Set<string>>(new Set());
  const alertTimeoutRef = useRef<number | null>(null);
  const followUpAlertTimerRef = useRef<number | null>(null);
  const incomingAlertRef = useRef<{
    id: string;
    type: 'audio' | 'video' | 'unlock' | 'message';
    title: string;
    subtitle: string;
    senderName: string;
  } | null>(null);
  const originalTitleRef = useRef(typeof document !== 'undefined' ? document.title : '');

  useEffect(() => {
    incomingAlertRef.current = incomingAlert;
    if (!incomingAlert && followUpAlertTimerRef.current) {
      window.clearTimeout(followUpAlertTimerRef.current);
      followUpAlertTimerRef.current = null;
    }
  }, [incomingAlert]);

  const scrollToLatestMessage = () => {
    if (clientMessagesContainerRef.current) {
      clientMessagesContainerRef.current.scrollTo({
        top: clientMessagesContainerRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  };

  const triggerIncomingAlert = (alertData: {
    id: string;
    type: 'audio' | 'video' | 'unlock' | 'message';
    title: string;
    subtitle: string;
    senderName: string;
  }) => {
    setIncomingAlert(alertData);
    if (alertTimeoutRef.current) {
      window.clearTimeout(alertTimeoutRef.current);
    }
    alertTimeoutRef.current = window.setTimeout(() => {
      setIncomingAlert(null);
    }, 18000);
  };

  // Reset tab title upon user focus
  useEffect(() => {
    const handleFocus = () => {
      if (originalTitleRef.current && typeof document !== 'undefined') {
        document.title = originalTitleRef.current;
      }
      if (followUpAlertTimerRef.current) {
        window.clearTimeout(followUpAlertTimerRef.current);
        followUpAlertTimerRef.current = null;
      }
    };
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('focus', handleFocus);
      if (alertTimeoutRef.current) {
        window.clearTimeout(alertTimeoutRef.current);
      }
      if (followUpAlertTimerRef.current) {
        window.clearTimeout(followUpAlertTimerRef.current);
      }
    };
  }, []);

  // Request browser/PWA notification permission
  const handleRequestNotificationPermission = async () => {
    crmAlarm.unlock();
    if (typeof window === 'undefined' || !('Notification' in window)) {
      alert('Seu navegador não oferece suporte a notificações na barra do sistema. Mantenha esta aba aberta para receber alertas sonoros na tela.');
      return;
    }

    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
      if (perm === 'granted') {
        setTestNotifSent(true);
        crmAlarm.playMessageNotification();
        await sendPwaPushNotification(`${effectiveCompanyName} • Notificações Ativadas!`, {
          body: isStudioCompany
            ? 'Tudo pronto! Você receberá avisos sonoros e na tela do seu celular assim que enviarmos seu áudio ou resposta.'
            : 'Tudo pronto! Você receberá avisos sonoros e na tela do seu celular assim que nossa equipe responder.',
          companyLogo: effectiveCompanyLogo || undefined,
          url: window.location.href,
          tag: 'atendepro-client-notif-test'
        });
        setTimeout(() => setTestNotifSent(false), 5000);
      }
    } catch (e) {
      console.warn("Erro ao solicitar permissão de notificação:", e);
    }
  };

  // Helper to extract voice actor / locutor from URL query parameters (Bossa Mídias site redirect)
  const getInitialLocutorFromUrl = (): string => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('locutor') || 
                params.get('voz') || 
                params.get('locutora') || 
                params.get('voice') || 
                params.get('speaker');
    if (!raw) return '';
    try {
      return decodeURIComponent(raw.replace(/\+/g, ' ')).trim();
    } catch (e) {
      return raw.replace(/\+/g, ' ').trim();
    }
  };

  // Form Fields for new chat request (isolated per company)
  const [chosenVoice, setChosenVoice] = useState<string>(() => (isStudioCompany ? getInitialLocutorFromUrl() : ''));
  const [clientName, setClientName] = useState(() => localStorage.getItem(`atendepro_client_name_${companyId}`) || '');
  const [clientPhone, setClientPhone] = useState(() => localStorage.getItem(`atendepro_client_phone_${companyId}`) || '');

  // Keep client session state strictly isolated if companyId switches dynamically
  useEffect(() => {
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const urlChatId = params?.get('chat') || params?.get('chatId');
    if (urlChatId && urlChatId.trim()) {
      const cleanId = urlChatId.trim();
      localStorage.setItem(`atendepro_client_chat_id_${companyId}`, cleanId);
      setChatId(cleanId);
    } else {
      setChatId(localStorage.getItem(`atendepro_client_chat_id_${companyId}`));
    }
    setActiveChat(null);
    setMessages([]);
    setClientName(localStorage.getItem(`atendepro_client_name_${companyId}`) || '');
    setClientPhone(localStorage.getItem(`atendepro_client_phone_${companyId}`) || '');
  }, [companyId]);

  // Helper de formatação de telefone / WhatsApp com DDD
  const formatPhoneNumber = (value: string): string => {
    const digits = value.replace(/\D/g, '').slice(0, 11);
    if (digits.length <= 2) return digits.length ? `(${digits}` : '';
    if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
    if (digits.length <= 10) {
      return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
    }
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7, 11)}`;
  };
  const [initialMsg, setInitialMsg] = useState(() => {
    if (!isStudioCompany) return '';
    const loc = getInitialLocutorFromUrl();
    if (loc) {
      return `Olá! Gostaria de fazer o pedido para gravação com a voz de: ${loc}.\n\nSegue o texto / briefing para a gravação:`;
    }
    return '';
  });

  // Watch for URL query parameter changes if user navigates dynamically
  useEffect(() => {
    if (!isStudioCompany) {
      if (chosenVoice) setChosenVoice('');
      return;
    }
    const loc = getInitialLocutorFromUrl();
    if (loc && !chosenVoice) {
      setChosenVoice(loc);
      if (!initialMsg) {
        setInitialMsg(`Olá! Gostaria de fazer o pedido para gravação com a voz de: ${loc}.\n\nSegue o texto / briefing para a gravação:`);
      }
    }
  }, [isStudioCompany]);

  // Form Field for actively writing messages
  const [currentMessage, setCurrentMessage] = useState('');
  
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
  
  const clientMessagesContainerRef = useRef<HTMLDivElement>(null);
  const activeChatRef = useRef<Chat | null>(null);

  // Keep activeChatRef synced
  useEffect(() => {
    activeChatRef.current = activeChat;
  }, [activeChat]);

  // Resolve current seller avatar strictly within this company
  const resolvedSellerAvatar = useMemo(() => {
    if (activeChat?.sellerAvatar) return activeChat.sellerAvatar;
    if (activeChat?.sellerId) {
      const stored = localStorage.getItem(`crm_seller_avatar_${companyId}_${activeChat.sellerId}`);
      if (stored) return stored;
    }
    if (activeChat?.sellerName) {
      const stored = localStorage.getItem(`crm_seller_avatar_${companyId}_${activeChat.sellerName.trim().toLowerCase()}`);
      if (stored) return stored;
    }
    return null;
  }, [activeChat?.sellerAvatar, activeChat?.sellerId, activeChat?.sellerName, companyId]);

  // Fallback: If chat has a seller assigned but missing avatar, fetch from Firestore user document
  useEffect(() => {
    if (!activeChat?.sellerId || activeChat.sellerAvatar) return;
    let isMounted = true;
    const fetchSellerAvatar = async () => {
      try {
        const uDoc = await getDoc(doc(db, 'companies', companyId, 'users', activeChat.sellerId!));
        if (uDoc.exists() && uDoc.data()?.avatarUrl && isMounted) {
          const fetchedAvatar = uDoc.data().avatarUrl;
          setActiveChat(prev => prev ? { ...prev, sellerAvatar: fetchedAvatar } : null);
        }
      } catch (e) {}
    };
    fetchSellerAvatar();
    return () => { isMounted = false; };
  }, [activeChat?.sellerId, activeChat?.sellerAvatar, companyId]);

  // 1. If chatId exists, listen to Chat doc and Messages subcollection in real time
  useEffect(() => {
    if (!chatId) return;

    // Chat Metadata listener
    const chatDocRef = doc(db, 'companies', companyId, 'chats', chatId);
    const unsubChat = onSnapshot(chatDocRef, (snapshot) => {
      if (snapshot.exists()) {
        const chatData = { id: snapshot.id, ...snapshot.data() } as Chat;
        setActiveChat(chatData);
        // Save backup of this chat metadata strictly per company
        localStorage.setItem(`atendepro_backup_chat_${companyId}_${chatId}`, JSON.stringify(chatData));
      } else {
        // Only wipe if there was an active chat previously loaded (meaning it was actually deleted on the server side)
        if (activeChatRef.current) {
          localStorage.removeItem(`atendepro_client_chat_id_${companyId}`);
          localStorage.removeItem(`atendepro_client_name_${companyId}`);
          setChatId(null);
          setActiveChat(null);
        }
      }
    }, (error) => {
      console.warn("Aviso ao carregar chat ao vivo em tempo real, usando backup local:", error);
      setSyncError(error instanceof Error ? error.message : String(error));
      const savedChat = localStorage.getItem(`atendepro_backup_chat_${companyId}_${chatId}`);
      if (savedChat) {
        try {
          setActiveChat(JSON.parse(savedChat));
        } catch (e) {}
      }
    });

    // Reset message tracking refs for this chat session
    seenMessageIdsRef.current = null;
    prevUnlockedIdsRef.current = new Set();

    // Messages array list listener (Index-free query with robust in-memory sorting)
    const messagesCollectionRef = collection(db, 'companies', companyId, 'chats', chatId, 'messages');
    
    const unsubMessages = onSnapshot(messagesCollectionRef, (snapshot) => {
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

      // Initialize seen refs on first load of this chat without triggering stale alerts
      if (seenMessageIdsRef.current === null) {
        seenMessageIdsRef.current = new Set(msgs.map((m) => m.id));
        prevUnlockedIdsRef.current = new Set(msgs.filter((m) => m.downloadUnlocked).map((m) => m.id));
      } else {
        const newSellerMsgs = msgs.filter(
          (m) => !seenMessageIdsRef.current!.has(m.id) && m.senderType === 'seller'
        );
        const newlyUnlockedMsgs = msgs.filter(
          (m) => m.downloadUnlocked && !prevUnlockedIdsRef.current.has(m.id)
        );

        msgs.forEach((m) => {
          seenMessageIdsRef.current!.add(m.id);
          if (m.downloadUnlocked) {
            prevUnlockedIdsRef.current.add(m.id);
          }
        });

        const targetMediaMsg =
          newSellerMsgs.find((m) => m.audioUrl || m.videoUrl) ||
          newSellerMsgs[newSellerMsgs.length - 1] ||
          newlyUnlockedMsgs[newlyUnlockedMsgs.length - 1];

        if (targetMediaMsg) {
          const isUnlockOnly = newSellerMsgs.length === 0 && newlyUnlockedMsgs.length > 0;
          const alertType: 'audio' | 'video' | 'unlock' | 'message' = isUnlockOnly || targetMediaMsg.downloadUnlocked
            ? 'unlock'
            : targetMediaMsg.audioUrl
            ? 'audio'
            : targetMediaMsg.videoUrl
            ? 'video'
            : 'message';

          const senderDisplay = targetMediaMsg.senderName || effectiveCompanyName;
          const alertTitle =
            alertType === 'unlock'
              ? '🔓 Download Liberado!'
              : alertType === 'audio'
              ? `🎧 ${effectiveCompanyName} enviou um áudio!`
              : alertType === 'video'
              ? `🎬 ${effectiveCompanyName} enviou um vídeo!`
              : `💬 Nova mensagem de ${senderDisplay}`;

          const alertSubtitle =
            alertType === 'unlock'
              ? 'Pagamento confirmado! Clique para baixar seu arquivo final agora.'
              : alertType === 'audio'
              ? targetMediaMsg.fileName
                ? `Arquivo: ${targetMediaMsg.fileName} • ${isStudioCompany ? 'Toque para ouvir a prévia.' : 'Toque para ouvir o áudio.'}`
                : isStudioCompany
                ? 'Sua prévia de áudio chegou! Toque para ouvir no player abaixo.'
                : 'Você recebeu um novo áudio! Toque para ouvir abaixo.'
              : alertType === 'video'
              ? targetMediaMsg.fileName
                ? `Vídeo: ${targetMediaMsg.fileName} • Toque para assistir.`
                : 'Seu vídeo chegou! Toque para assistir agora.'
              : targetMediaMsg.imageUrl
              ? '📷 Enviou uma imagem no chat.'
              : targetMediaMsg.text || 'Respondeu o seu atendimento.';

          // 1. Som de notificação (3 toques chamativos para áudio/vídeo/liberação, toque simples para texto)
          if (alertType === 'audio' || alertType === 'video' || alertType === 'unlock') {
            crmAlarm.playUrgentClientAlert();
          } else {
            crmAlarm.playMessageNotification();
          }

          // 2. Vibração forte no celular (se suportado)
          if (typeof navigator !== 'undefined' && navigator.vibrate) {
            try {
              navigator.vibrate([350, 120, 350, 120, 500]);
            } catch (e) {}
          }

          // 3. Banner visual chamativo dentro da própria tela do cliente
          triggerIncomingAlert({
            id: targetMediaMsg.id,
            type: alertType,
            title: alertTitle,
            subtitle: alertSubtitle,
            senderName: senderDisplay,
          });

          // 4. Notificação nativa via Service Worker (funciona no celular Android mesmo com aba minimizada!)
          sendPwaPushNotification(alertTitle, {
            body: alertSubtitle,
            companyLogo: effectiveCompanyLogo || undefined,
            url: window.location.href,
            tag: `atendepro-client-${targetMediaMsg.id || Date.now()}`,
            renotify: true,
            requireInteraction: true,
            vibrate: [350, 120, 350, 120, 500],
          });

          // 4b. Lembrete único de reforço após 12s no celular caso o cliente ainda não tenha interagido/visualizado
          if (followUpAlertTimerRef.current) {
            window.clearTimeout(followUpAlertTimerRef.current);
          }
          followUpAlertTimerRef.current = window.setTimeout(() => {
            followUpAlertTimerRef.current = null;
            if (incomingAlertRef.current?.id === targetMediaMsg.id || (typeof document !== 'undefined' && document.hidden)) {
              crmAlarm.playMessageNotification();
              if (typeof navigator !== 'undefined' && navigator.vibrate) {
                try {
                  navigator.vibrate([400, 150, 400]);
                } catch (e) {}
              }
              sendPwaPushNotification(`🔔 Lembrete: ${alertTitle}`, {
                body: alertSubtitle,
                companyLogo: effectiveCompanyLogo || undefined,
                url: window.location.href,
                tag: `atendepro-client-reminder-${targetMediaMsg.id || Date.now()}`,
                renotify: true,
                requireInteraction: true,
                vibrate: [400, 150, 400],
              });
            }
          }, 12000);

          // 5. Atualiza o título da aba caso esteja em segundo plano
          if (typeof document !== 'undefined' && document.hidden) {
            document.title = `🔔 ${alertTitle}`;
          }
        }
      }

      setMessages(msgs);
      // Save backup of messages strictly per company
      localStorage.setItem(`atendepro_backup_msgs_${companyId}_${chatId}`, JSON.stringify(msgs));
      
      // Mark read list for client side (if last message came from seller, write update to chat that customer has seen it)
      const currentActiveChat = activeChatRef.current;
      if (currentActiveChat && currentActiveChat.lastMessageSender === 'seller' && currentActiveChat.unreadByClient) {
        getDoc(chatDocRef).then((snap) => {
          if (snap.exists()) {
            updateDoc(chatDocRef, { unreadByClient: false }).catch(err => console.log("Erro auto-read client:", err));
          }
        }).catch(err => console.log("Erro ao checar chat antes de auto-read client:", err));
      }
    }, (error) => {
      console.warn("Aviso ao carregar mensagens ao vivo em tempo real, usando backup local:", error);
      setSyncError(error instanceof Error ? error.message : String(error));
      const savedMsgs = localStorage.getItem(`atendepro_backup_msgs_${companyId}_${chatId}`);
      if (savedMsgs) {
        try {
          setMessages(JSON.parse(savedMsgs));
        } catch (e) {}
      }
    });

    return () => {
      unsubChat();
      unsubMessages();
    };
  }, [chatId, companyId]);

  // Scroll inner chat container down safely upon new messages without moving window
  useEffect(() => {
    if (clientMessagesContainerRef.current) {
      clientMessagesContainerRef.current.scrollTop = clientMessagesContainerRef.current.scrollHeight;
    }
  }, [messages.length]);

  const handleStartChat = async (e: React.FormEvent) => {
    e.preventDefault();
    crmAlarm.unlock();
    const cleanPhoneDigits = (clientPhone || '').replace(/\D/g, '');

    if (!clientName.trim()) {
      alert('Por favor, informe seu nome para iniciar o atendimento.');
      return;
    }

    if (!clientPhone.trim() || cleanPhoneDigits.length < 10) {
      alert('O número de WhatsApp com DDD é obrigatório para darmos andamento ao seu atendimento. Por favor, digite seu número completo.');
      return;
    }

    setLoading(true);
    const newChatId = 'chat_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now().toString().slice(-4);

    const finalVoice = isStudioCompany ? chosenVoice.trim() : '';
    const finalBriefing = isStudioCompany ? initialMsg.trim() : '';

    const generatedChat: Chat = {
      id: newChatId,
      companyId,
      clientName: clientName.trim(),
      clientPhone: clientPhone.trim(),
      status: ChatStatus.NEW,
      unreadBySeller: true,
      unreadByClient: false,
      chosenVoice: finalVoice || undefined,
      locutor: finalVoice || undefined,
      isStudioDelivery: Boolean(finalVoice || isStudioCompany),
      lastMessage: finalVoice ? `🎙️ Voz: ${finalVoice} • ${finalBriefing || 'Pedido de gravação'}` : (finalBriefing || 'Iniciou o atendimento'),
      lastMessageAt: new Date().toISOString(),
      lastMessageSender: 'client',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const firstMsgText = finalVoice 
      ? `🎙️ **Pedido de Locução - Voz Escolhida: ${finalVoice}**\n\n${finalBriefing || 'Olá! Gostaria de fazer o pedido para gravação com este locutor.'}`
      : (finalBriefing || 'Olá! Gostaria de iniciar um atendimento.');

    const generatedFirstMsg: Message = {
      id: 'msg_first_' + Math.random().toString(36).substring(2, 9),
      chatId: newChatId,
      companyId,
      senderType: 'client',
      senderName: clientName.trim(),
      text: firstMsgText,
      chosenVoice: finalVoice || undefined,
      locutor: finalVoice || undefined,
      isStudioDelivery: Boolean(finalVoice || isStudioCompany),
      createdAt: new Date().toISOString()
    };

    // Define offline backup immediately so the screen transitions instantly and transparently (scoped per company)
    localStorage.setItem(`atendepro_backup_chat_${companyId}_${newChatId}`, JSON.stringify(generatedChat));
    localStorage.setItem(`atendepro_backup_msgs_${companyId}_${newChatId}`, JSON.stringify([generatedFirstMsg]));
    localStorage.setItem(`atendepro_client_chat_id_${companyId}`, newChatId);
    localStorage.setItem(`atendepro_client_name_${companyId}`, clientName.trim());
    localStorage.setItem(`atendepro_client_phone_${companyId}`, clientPhone.trim());

    // Prepare lead record for marketing / promotions
    const leadDocId = cleanPhoneDigits ? `lead_${cleanPhoneDigits}` : `lead_${newChatId}`;
    const leadRecord: Lead = {
      id: leadDocId,
      companyId,
      name: clientName.trim(),
      phone: clientPhone.trim(),
      firstContactAt: new Date().toISOString(),
      lastContactAt: new Date().toISOString(),
      lastMessage: initialMsg.trim() || 'Iniciou o atendimento',
      totalContactsCount: 1,
      status: 'active',
      source: 'chat_widget'
    };

    // Save lead in local backup immediately
    try {
      const localLeadsKey = `atendepro_leads_${companyId}`;
      const existingLocalLeads: Lead[] = JSON.parse(localStorage.getItem(localLeadsKey) || '[]');
      const foundIdx = existingLocalLeads.findIndex(l => l.id === leadDocId || (cleanPhoneDigits && l.phone.replace(/\D/g, '') === cleanPhoneDigits));
      if (foundIdx >= 0) {
        existingLocalLeads[foundIdx] = {
          ...existingLocalLeads[foundIdx],
          name: clientName.trim() || existingLocalLeads[foundIdx].name,
          phone: clientPhone.trim() || existingLocalLeads[foundIdx].phone,
          lastContactAt: new Date().toISOString(),
          lastMessage: initialMsg.trim() || existingLocalLeads[foundIdx].lastMessage,
          totalContactsCount: (existingLocalLeads[foundIdx].totalContactsCount || 1) + 1
        };
      } else {
        existingLocalLeads.unshift(leadRecord);
      }
      localStorage.setItem(localLeadsKey, JSON.stringify(existingLocalLeads));
    } catch (e) {}

    try {
      // Create new chat doc in Firestore silently
      await setDoc(doc(db, 'companies', companyId, 'chats', newChatId), sanitizeFirestoreData(generatedChat));

      // Save lead doc in Firestore silently for future marketing/promotions
      try {
        const leadRef = doc(db, 'companies', companyId, 'leads', leadDocId);
        const leadSnap = await getDoc(leadRef);
        if (leadSnap.exists()) {
          const old = leadSnap.data() as Lead;
          await setDoc(leadRef, sanitizeFirestoreData({
            ...old,
            name: clientName.trim() || old.name,
            phone: clientPhone.trim() || old.phone,
            lastContactAt: new Date().toISOString(),
            lastMessage: initialMsg.trim() || old.lastMessage,
            totalContactsCount: (old.totalContactsCount || 1) + 1
          }), { merge: true });
        } else {
          await setDoc(leadRef, sanitizeFirestoreData(leadRecord));
        }
      } catch (leadError) {
        console.warn("Aviso: Falha silenciosa ao salvar lead no Firestore:", leadError);
      }

      // Create first message if provided in Firestore silently
      const messagesRef = collection(db, 'companies', companyId, 'chats', newChatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId: newChatId,
        companyId,
        senderType: 'client',
        senderName: clientName.trim(),
        text: firstMsgText,
        createdAt: new Date().toISOString()
      }));
      console.log("Chamado criado com sucesso no banco remoto Firestore.");
      setSyncError(null);
    } catch (err) {
      console.warn("Aviso: Conexão do Firestore com instabilidade. Operando em contingência local:", err);
      setSyncError(err instanceof Error ? err.message : String(err));
      // We don't block the client with a generic error alert anymore!
    } finally {
      // Always transition into live chat immediately using local/state backup
      setChatId(newChatId);
      setActiveChat(generatedChat);
      setMessages([generatedFirstMsg]);
      setLoading(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentMessage.trim() || !chatId) return;

    const messageText = currentMessage.trim();
    setCurrentMessage('');

    // Create message object to show on-screen immediately (Optimistic update)
    const newMsgId = 'msg_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now().toString().slice(-4);
    const newMsg: Message = {
      id: newMsgId,
      chatId,
      companyId,
      senderType: 'client',
      senderName: activeChat?.clientName || clientName || 'Cliente',
      text: messageText,
      createdAt: new Date().toISOString()
    };

    // Update active state and cache local backups
    const updatedMessages = [...messages, newMsg];
    setMessages(updatedMessages);
    localStorage.setItem(`atendepro_backup_msgs_${companyId}_${chatId}`, JSON.stringify(updatedMessages));

    if (activeChat) {
      const updatedChat = {
        ...activeChat,
        lastMessage: messageText,
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'client' as const,
        unreadBySeller: true,
        updatedAt: new Date().toISOString()
      };
      setActiveChat(updatedChat);
      localStorage.setItem(`atendepro_backup_chat_${companyId}_${chatId}`, JSON.stringify(updatedChat));
    }

    try {
      const messagesRef = collection(db, 'companies', companyId, 'chats', chatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId,
        companyId,
        senderType: 'client',
        senderName: activeChat?.clientName || clientName || 'Cliente',
        text: messageText,
        createdAt: new Date().toISOString()
      }));

      // Update Chat record status
      const chatDocRef = doc(db, 'companies', companyId, 'chats', chatId);
      
      const chatPayload = activeChat ? {
        ...activeChat,
        lastMessage: messageText,
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'client' as const,
        unreadBySeller: true,
        updatedAt: new Date().toISOString()
      } : {
        id: chatId,
        companyId,
        clientName: clientName || 'Cliente',
        clientPhone: '',
        status: ChatStatus.NEW,
        unreadBySeller: true,
        unreadByClient: false,
        lastMessage: messageText,
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'client' as const,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      // Using setDoc with merge: true ensures that even if the customer's chat document doesn't exist in Firestore,
      // it gets completely created/reconstructed instantly on message delivery.
      await setDoc(chatDocRef, sanitizeFirestoreData(chatPayload), { merge: true });
      setSyncError(null);
    } catch (err) {
      console.warn("Aviso: Conexão remota offline para enviar mensagens. Guardadas localmente no navegador por enquanto.", err);
      setSyncError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !chatId) return;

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
      // 1. Upload directly to ImgBB and obtain lightweight permanent URL
      const imageUrl = await uploadToImgBB(file);

      // 2. Build Message with image URL
      const newMsgId = 'msg_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now().toString().slice(-4);
      const newMsg: Message = {
        id: newMsgId,
        chatId,
        companyId,
        senderType: 'client',
        senderName: activeChat?.clientName || clientName || 'Cliente',
        text: '📷 Foto enviada',
        imageUrl,
        createdAt: new Date().toISOString()
      };

      // Optimistic update
      const updatedMessages = [...messages, newMsg];
      setMessages(updatedMessages);
      localStorage.setItem(`atendepro_backup_msgs_${companyId}_${chatId}`, JSON.stringify(updatedMessages));

      if (activeChat) {
        const updatedChat = {
          ...activeChat,
          lastMessage: '📷 Foto',
          lastMessageAt: new Date().toISOString(),
          lastMessageSender: 'client' as const,
          unreadBySeller: true,
          updatedAt: new Date().toISOString()
        };
        setActiveChat(updatedChat);
        localStorage.setItem(`atendepro_backup_chat_${companyId}_${chatId}`, JSON.stringify(updatedChat));
      }

      // Save message to Firestore with ImgBB URL only (no heavy binary stored in DB!)
      const messagesRef = collection(db, 'companies', companyId, 'chats', chatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId,
        companyId,
        senderType: 'client',
        senderName: activeChat?.clientName || clientName || 'Cliente',
        text: '📷 Foto enviada',
        imageUrl,
        createdAt: new Date().toISOString()
      }));

      const chatDocRef = doc(db, 'companies', companyId, 'chats', chatId);
      const chatPayload = activeChat ? {
        ...activeChat,
        lastMessage: '📷 Foto',
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'client' as const,
        unreadBySeller: true,
        updatedAt: new Date().toISOString()
      } : {
        id: chatId,
        companyId,
        clientName: clientName || 'Cliente',
        clientPhone: '',
        status: ChatStatus.NEW,
        unreadBySeller: true,
        unreadByClient: false,
        lastMessage: '📷 Foto',
        lastMessageAt: new Date().toISOString(),
        lastMessageSender: 'client' as const,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await setDoc(chatDocRef, sanitizeFirestoreData(chatPayload), { merge: true });

    } catch (err) {
      console.error("Erro ao enviar foto via ImgBB:", err);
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
    if (!chatId || !isRecording) return;
    try {
      const { blob, duration } = await stopRecording();
      await sendAudioMessage(blob, duration);
    } catch (err: any) {
      console.error('Erro ao parar gravação:', err);
      setUploadError(err.message || 'Erro ao finalizar gravação de áudio.');
      setTimeout(() => setUploadError(null), 4000);
    }
  };

  const handleAudioFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !chatId) return;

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
    await sendAudioMessage(file, duration, cleanLabel);
    if (audioFileInputRef.current) audioFileInputRef.current.value = '';
  };

  const sendAudioMessage = async (fileOrBlob: Blob | File, duration?: number, customLabel?: string) => {
    if (!chatId) return;
    setIsUploadingAudio(true);
    setUploadError(null);

    const messageText = customLabel || '🎤 Mensagem de Voz';

    try {
      // 1. Upload para o banco Turso em chunks (0 bytes pesados no Firestore)
      const { audioUrl } = await uploadAudio(fileOrBlob);

      const newMsgId = 'msg_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now().toString().slice(-4);
      const nowIso = new Date().toISOString();
      const newMsg: Message = {
        id: newMsgId,
        chatId,
        companyId,
        senderType: 'client',
        senderName: activeChat?.clientName || clientName || 'Cliente',
        text: messageText,
        audioUrl,
        audioDuration: duration,
        createdAt: nowIso
      };

      // Save message to Firestore with short audio reference (turso://...)
      const messagesRef = collection(db, 'companies', companyId, 'chats', chatId, 'messages');
      await addDoc(messagesRef, sanitizeFirestoreData({
        chatId,
        companyId,
        senderType: 'client',
        senderName: activeChat?.clientName || clientName || 'Cliente',
        text: messageText,
        audioUrl,
        audioDuration: duration || null,
        createdAt: nowIso
      }));

      const updatedMessages = [...messages, newMsg];
      setMessages(updatedMessages);
      localStorage.setItem(`atendepro_backup_msgs_${companyId}_${chatId}`, JSON.stringify(updatedMessages));

      if (activeChat) {
        const updatedChat = {
          ...activeChat,
          lastMessage: messageText,
          lastMessageAt: nowIso,
          lastMessageSender: 'client' as const,
          unreadBySeller: true,
          updatedAt: nowIso
        };
        setActiveChat(updatedChat);
        localStorage.setItem(`atendepro_backup_chat_${companyId}_${chatId}`, JSON.stringify(updatedChat));
      }

      const chatDocRef = doc(db, 'companies', companyId, 'chats', chatId);
      const chatPayload = activeChat ? {
        ...activeChat,
        lastMessage: messageText,
        lastMessageAt: nowIso,
        lastMessageSender: 'client' as const,
        unreadBySeller: true,
        updatedAt: nowIso
      } : {
        id: chatId,
        companyId,
        clientName: clientName || 'Cliente',
        clientPhone: '',
        status: ChatStatus.NEW,
        unreadBySeller: true,
        unreadByClient: false,
        lastMessage: messageText,
        lastMessageAt: nowIso,
        lastMessageSender: 'client' as const,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      await setDoc(chatDocRef, sanitizeFirestoreData(chatPayload), { merge: true });

    } catch (err) {
      console.error('Erro ao enviar áudio do cliente:', err);
      setUploadError(err instanceof Error ? err.message : 'Erro ao processar envio de áudio.');
      setTimeout(() => setUploadError(null), 6000);
    } finally {
      setIsUploadingAudio(false);
    }
  };

  const clearChatSession = () => {
    if (confirm('Deseja mesmo encerrar e abrir uma nova solicitação de atendimento?')) {
      localStorage.removeItem(`atendepro_client_chat_id_${companyId}`);
      localStorage.removeItem(`atendepro_client_name_${companyId}`);
      setChatId(null);
      setActiveChat(null);
      setMessages([]);
      setChosenVoice('');
      setInitialMsg('');
    }
  };

  // If no chatId is tracked, show clean register login form
  if (!chatId) {
    return (
      <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200/80 shadow-2xl shadow-slate-200/60 overflow-hidden mt-4 transition-all duration-300">
        
        {/* Header Block with Clean Minimalist Gradient */}
        <div className="bg-gradient-to-br from-indigo-600 via-indigo-700 to-slate-900 text-white p-7 sm:p-8 relative overflow-hidden text-center">
          {/* Subtle geometric circles in background */}
          <div className="absolute -right-8 -top-8 w-32 h-32 rounded-full bg-white/5 pointer-events-none"></div>
          <div className="absolute -left-6 -bottom-6 w-24 h-24 rounded-full bg-white/5 pointer-events-none"></div>
          
          <div className="relative z-10 flex flex-col items-center">
            <div className="w-20 h-20 rounded-2xl border-2 border-white/25 overflow-hidden bg-white/10 backdrop-blur-md shadow-xl flex items-center justify-center mb-3">
              {effectiveCompanyLogo && !logoFailed ? (
                <img
                  src={effectiveCompanyLogo}
                  referrerPolicy="no-referrer"
                  alt={`${effectiveCompanyName} Logo`}
                  onError={() => setLogoFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-2xl font-black tracking-tight text-white">
                  {effectiveCompanyName.slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>

            {operatingStatus.isConfigured ? (
              operatingStatus.isOpen ? (
                <span className="text-[11px] font-bold text-emerald-200 tracking-wider uppercase px-2.5 py-0.5 rounded-full bg-emerald-500/20 backdrop-blur-sm border border-emerald-400/30 mb-1.5 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                  <span>Aberto Agora • {operatingStatus.scheduleText}</span>
                </span>
              ) : (
                <span className="text-[11px] font-bold text-amber-200 tracking-wider uppercase px-2.5 py-0.5 rounded-full bg-amber-500/20 backdrop-blur-sm border border-amber-400/30 mb-1.5 flex items-center gap-1.5">
                  <Clock className="w-3 h-3 text-amber-300" />
                  <span>Fora do Expediente • {operatingStatus.scheduleText}</span>
                </span>
              )
            ) : (
              <span className="text-[11px] font-bold text-indigo-200 tracking-wider uppercase px-2.5 py-0.5 rounded-full bg-white/10 backdrop-blur-sm border border-white/10 mb-1.5">
                Atendimento Online
              </span>
            )}
            <h2 className="text-2xl font-extrabold text-white tracking-tight">{effectiveCompanyName}</h2>
            <p className="text-xs text-indigo-100/90 mt-1 max-w-xs leading-relaxed">
              Inicie uma conversa em tempo real com nossa equipe de suporte e vendas
            </p>
          </div>
        </div>

        {/* Content Form Body */}
        <form onSubmit={handleStartChat} className="p-6 sm:p-7 space-y-4">
          {/* Offline notice if store is currently closed */}
          {!operatingStatus.isOpen && (
            <div className="p-3.5 bg-amber-50 border border-amber-200/80 rounded-2xl text-amber-900 text-xs flex items-start gap-3 shadow-sm">
              <Clock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold text-amber-950">Aviso de Horário de Atendimento:</p>
                <p className="text-amber-800 leading-relaxed text-[11px]">
                  {operatingStatus.message}
                </p>
                {operatingStatus.nextOpenText && (
                  <p className="text-[11px] font-semibold text-amber-900 flex items-center gap-1">
                    <Calendar className="w-3 h-3 text-amber-600" />
                    <span>{operatingStatus.nextOpenText}</span>
                  </p>
                )}
                <p className="text-[10px] text-amber-700/90 pt-0.5 font-medium">
                  ✅ Deixe seu nome, WhatsApp e mensagem abaixo. Seu chamado ficará registrado na fila e nossa equipe responderá você assim que abrirmos!
                </p>
              </div>
            </div>
          )}
          {/* Locutor Selecionado no Site (Bossa Mídias) Banner - exclusivo Produtora Bossa */}
          {isStudioCompany && chosenVoice && (
            <div className="p-3.5 bg-gradient-to-r from-purple-50 via-indigo-50 to-purple-50 border border-purple-200 rounded-2xl text-purple-950 text-xs flex items-center justify-between gap-3 shadow-xs animate-fade-in">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-purple-200">
                  <Mic className="w-5 h-5 text-white" />
                </div>
                <div className="truncate">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] uppercase font-black text-purple-700 tracking-wider">Locutor Selecionado</span>
                    <span className="text-[9px] bg-purple-200/80 text-purple-900 font-bold px-1.5 py-0.2 rounded">Bossa Mídias</span>
                  </div>
                  <p className="text-sm font-black text-slate-900 truncate mt-0.5">{chosenVoice}</p>
                </div>
              </div>
              <span className="text-[10px] text-purple-700 font-bold bg-white px-2 py-1 rounded-lg border border-purple-200 shrink-0">
                ✓ Pré-selecionado
              </span>
            </div>
          )}

          {/* Campo de Locutor / Voz Escolhida - exclusivo Produtora Bossa */}
          {isStudioCompany && (
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Mic className="w-3.5 h-3.5 text-purple-600" />
                  <span>Locutor / Voz Escolhida:</span>
                </span>
                {chosenVoice ? (
                  <span className="text-[10px] text-purple-700 font-semibold lowercase">
                    (capturado do site)
                  </span>
                ) : (
                  <span className="text-slate-400 font-normal lowercase">(opcional)</span>
                )}
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={chosenVoice}
                  onChange={(e) => setChosenVoice(e.target.value)}
                  placeholder="Ex: Anderson, Carlos, Mariana, etc."
                  className="w-full text-slate-800 text-base sm:text-sm py-2.5 px-3.5 pl-10 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500/20 focus:border-purple-600 transition-all font-medium placeholder:text-slate-400"
                />
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-purple-500">
                  <Mic className="w-4 h-4" />
                </div>
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block mb-1 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-indigo-600" />
                <span>Como podemos lhe chamar? *</span>
              </span>
              <span className="text-[10px] text-rose-600 bg-rose-50 border border-rose-200 px-2 py-0.2 rounded-full font-bold">
                Obrigatório
              </span>
            </label>
            <div className="relative">
              <input
                type="text"
                required
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="Seu nome completo ou apelido"
                className="w-full text-slate-800 text-base sm:text-sm py-2.5 px-3.5 pl-10 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all font-medium placeholder:text-slate-400"
              />
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <User className="w-4 h-4" />
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-slate-700 uppercase tracking-wider block mb-1 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-indigo-600" />
                <span>WhatsApp / Celular com DDD *</span>
              </span>
              <span className="text-[10px] text-rose-600 bg-rose-50 border border-rose-200 px-2 py-0.2 rounded-full font-bold">
                Obrigatório
              </span>
            </label>
            <div className="relative">
              <input
                type="tel"
                required
                value={clientPhone}
                onChange={(e) => setClientPhone(formatPhoneNumber(e.target.value))}
                placeholder="(85) 98765-4321"
                className="w-full text-slate-800 text-base sm:text-sm py-2.5 px-3.5 pl-10 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all font-medium placeholder:text-slate-400"
              />
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Phone className="w-4 h-4" />
              </div>
            </div>
            <p className="text-[11px] text-slate-500 pt-0.5">
              {isStudioCompany
                ? '📱 Necessário para envio de prévias, confirmação e contato direto pelo WhatsApp.'
                : '📱 Necessário para retorno e atendimento direto pelo WhatsApp.'}
            </p>
          </div>

          {isStudioCompany && (
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1 flex items-center justify-between">
                <span>{chosenVoice ? 'Texto para Gravação / Briefing do Pedido:' : 'Qual sua dúvida ou solicitação inicial?'}</span>
                {chosenVoice && (
                  <span className="text-[10px] text-purple-700 font-bold bg-purple-50 px-2 py-0.5 rounded-full border border-purple-100">
                    Briefing do Locutor
                  </span>
                )}
              </label>
              <textarea
                rows={chosenVoice ? 3 : 2}
                value={initialMsg}
                onChange={(e) => setInitialMsg(e.target.value)}
                placeholder={chosenVoice ? "Cole ou digite aqui o texto que o locutor deverá gravar (ou tire dúvidas sobre prazos e valores)..." : "Digite aqui o que você precisa..."}
                className="w-full text-slate-800 text-base sm:text-sm p-3 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all placeholder:text-slate-400 resize-none"
              />
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl font-bold text-sm shadow-lg shadow-indigo-200 flex items-center justify-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Conectando Atendimento...</span>
                </>
              ) : (
                <>
                  <MessageSquare className="w-4 h-4" />
                  <span>Iniciar Atendimento ao Vivo</span>
                </>
              )}
            </button>
          </div>

          {/* Quick return link to master menu */}
          {onGoBack && (
            <div className="pt-2 text-center border-t border-slate-100">
              <button
                type="button"
                onClick={onGoBack}
                className="text-xs text-slate-400 hover:text-slate-700 transition-colors uppercase tracking-wider font-semibold cursor-pointer"
              >
                Voltar ao menu inicial
              </button>
            </div>
          )}
        </form>
      </div>
    );
  }

  // Active Live Chat widget structure
  return (
    <div className="max-w-2xl w-full bg-slate-50 rounded-2xl border border-slate-200 shadow-xl overflow-hidden h-[calc(100dvh-70px)] min-h-[460px] sm:h-[630px] flex flex-col transition-all duration-300">
      
      {/* Active Conversation Header */}
      <div className="bg-gradient-to-r from-indigo-700 via-indigo-600 to-slate-900 text-white shrink-0 shadow-md relative">
        {/* Company Brand Bar (Always shows Company Logo + Name even when seller joins) */}
        <div className="px-3.5 py-2 sm:px-5 bg-black/20 border-b border-white/10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-lg overflow-hidden bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              {effectiveCompanyLogo && !logoFailed ? (
                <img
                  src={effectiveCompanyLogo}
                  referrerPolicy="no-referrer"
                  alt={effectiveCompanyName}
                  onError={() => setLogoFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-[10px] font-black text-white">
                  {effectiveCompanyName.slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>
            <span className="text-xs font-extrabold tracking-wide text-white truncate">
              {effectiveCompanyName}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[10px] bg-slate-800/80 text-slate-200 border border-white/15 font-bold px-2 py-0.5 rounded-full uppercase tracking-wider">
              ID: {chatId.replace('chat_', '').slice(0, 5)}
            </span>
            <button
              onClick={clearChatSession}
              title="Encerrar e abrir outro chamado"
              className="text-[11px] bg-black/25 hover:bg-black/40 px-2.5 py-1 rounded-lg text-white font-semibold flex items-center gap-1 transition-colors border border-white/15 cursor-pointer shadow-sm"
            >
              <XCircle className="w-3.5 h-3.5 text-rose-300" />
              <span className="hidden sm:inline">Novo Chamado</span>
            </button>
          </div>
        </div>

        {/* Seller / Status Info Row */}
        <div className="px-3.5 py-2.5 sm:px-5 sm:py-3 flex items-center gap-3">
          {/* Seller / Store Avatar Profile */}
          <div className="relative shrink-0">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-white/10 flex items-center justify-center border-2 border-white/30 overflow-hidden shadow-inner bg-slate-800">
              {(resolvedSellerAvatar || activeChat?.sellerAvatar) ? (
                <img 
                  src={resolvedSellerAvatar || activeChat?.sellerAvatar || ''} 
                  referrerPolicy="no-referrer" 
                  alt={activeChat?.sellerName || 'Atendente'} 
                  className="w-full h-full object-cover" 
                />
              ) : effectiveCompanyLogo && !logoFailed ? (
                <img 
                  src={effectiveCompanyLogo} 
                  referrerPolicy="no-referrer" 
                  alt={effectiveCompanyName} 
                  onError={() => setLogoFailed(true)}
                  className="w-full h-full object-cover" 
                />
              ) : (
                <User className="w-5 h-5 text-indigo-200" />
              )}
            </div>

            {/* Online Status Dot */}
            <span className="absolute bottom-0 right-0 w-3.5 h-3.5 rounded-full bg-emerald-500 border-2 border-indigo-700 flex items-center justify-center shadow-sm">
              <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse"></span>
            </span>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-bold text-sm tracking-tight text-white flex items-center gap-1.5">
                <span>{activeChat?.sellerName ? activeChat.sellerName : effectiveCompanyName}</span>
                {activeChat?.sellerName && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                    <ShieldCheck className="w-3 h-3 text-emerald-300" />
                    <span>Atendente Real</span>
                  </span>
                )}
              </h3>
              {(isStudioCompany || activeChat?.chosenVoice || activeChat?.locutor) && (activeChat?.chosenVoice || activeChat?.locutor || chosenVoice) && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-purple-500/40 text-purple-100 border border-purple-400/40">
                  <Mic className="w-3 h-3 text-purple-300" />
                  <span>Voz: {activeChat?.chosenVoice || activeChat?.locutor || chosenVoice}</span>
                </span>
              )}
            </div>
            
            {/* Status Queue details */}
            <div className="text-xs text-indigo-100 flex items-center gap-1.5 mt-0.5">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500"></span>
              </span>
              <span className="truncate">
                {activeChat?.status === ChatStatus.NEW && 'Aguardando atendente iniciar...'}
                {activeChat?.status === ChatStatus.ACTIVE && `Você está conversando com ${activeChat.sellerName}`}
                {activeChat?.status === ChatStatus.CLOSED && 'Chamado Concluído / Encerrado'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Web Notification Permission Prompt Banner */}
      {notificationPermission !== 'granted' && showNotificationPrompt && (
        <div className="bg-indigo-950 border-b border-indigo-800 px-3.5 py-2.5 text-white text-xs flex items-center justify-between gap-2.5 shadow-inner shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-indigo-500/20 text-indigo-300 flex items-center justify-center shrink-0">
              <BellRing className="w-4 h-4 text-amber-300 animate-bounce" />
            </div>
            <div className="min-w-0">
              <p className="font-bold leading-tight text-white">Receber aviso no celular quando respondermos?</p>
              <p className="text-[11px] text-indigo-200 line-clamp-1">
                {isStudioCompany
                  ? 'Ative para o celular apitar e mostrar na tela assim que enviarmos seu áudio ou resposta.'
                  : 'Ative para o celular apitar e mostrar na tela assim que nossa equipe responder.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleRequestNotificationPermission}
              className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 active:bg-amber-500 text-slate-950 font-extrabold text-[11px] rounded-lg transition-colors cursor-pointer shadow-sm flex items-center gap-1"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>Ativar Alerta</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowNotificationPrompt(false);
                localStorage.setItem('atendepro_notif_prompt_dismissed', 'true');
              }}
              className="p-1.5 text-indigo-300 hover:text-white rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
              title="Dispensar"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Test Notification Confirmation */}
      {testNotifSent && (
        <div className="bg-emerald-900 border-b border-emerald-700 px-4 py-2 text-white text-xs flex items-center gap-2 animate-fadeIn shrink-0">
          <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
          <span>
            {isStudioCompany
              ? '✅ Alertas Ativados! Você receberá aviso sonoro e notificação no celular assim que enviarmos sua gravação ou resposta.'
              : '✅ Alertas Ativados! Você receberá aviso sonoro e notificação no celular assim que nossa equipe responder.'}
          </span>
        </div>
      )}

      {/* Waiting Queue Reminder Tip */}
      {activeChat?.status === ChatStatus.NEW && !incomingAlert && (
        <div className="bg-indigo-50 border-b border-indigo-100 px-3.5 py-1.5 text-indigo-900 text-[11px] flex items-center gap-2 shrink-0">
          <Clock className="w-3.5 h-3.5 text-indigo-600 shrink-0 animate-pulse" />
          <span className="truncate">
            {isStudioCompany ? (
              <><strong>Aguarde aqui:</strong> Mantenha esta tela aberta para receber o aviso sonoro ao vivo assim que o produtor enviar seu material.</>
            ) : (
              <><strong>Aguarde aqui:</strong> Mantenha esta tela aberta para receber o aviso sonoro ao vivo assim que um atendente responder.</>
            )}
          </span>
        </div>
      )}

      {/* Prominent In-Screen Incoming Audio/Video/Unlock Alert Banner */}
      {incomingAlert && (
        <div
          className={`px-3.5 py-2.5 border-b flex items-center justify-between gap-2.5 shadow-md animate-fade-in shrink-0 ${
            incomingAlert.type === 'unlock'
              ? 'bg-emerald-600 border-emerald-700 text-white'
              : 'bg-gradient-to-r from-indigo-600 via-purple-600 to-indigo-700 border-indigo-800 text-white'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-white/20 flex items-center justify-center shrink-0 animate-bounce">
              {incomingAlert.type === 'unlock' ? (
                <Unlock className="w-4 h-4 text-white" />
              ) : incomingAlert.type === 'video' ? (
                <Video className="w-4 h-4 text-white" />
              ) : incomingAlert.type === 'audio' ? (
                <Music className="w-4 h-4 text-white" />
              ) : (
                <BellRing className="w-4 h-4 text-amber-300" />
              )}
            </div>
            <div className="min-w-0">
              <p className="font-extrabold text-xs leading-tight truncate">{incomingAlert.title}</p>
              <p className="text-[11px] text-white/90 truncate">{incomingAlert.subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                scrollToLatestMessage();
                setIncomingAlert(null);
              }}
              className="px-2.5 py-1.5 bg-white text-slate-900 hover:bg-amber-300 font-extrabold text-[11px] rounded-lg shadow-sm transition-colors cursor-pointer"
            >
              {incomingAlert.type === 'audio' ? 'Ouvir Agora' : incomingAlert.type === 'unlock' ? 'Baixar Agora' : 'Ver Agora'}
            </button>
            <button
              type="button"
              onClick={() => setIncomingAlert(null)}
              className="p-1 text-white/80 hover:text-white rounded-lg hover:bg-white/15 transition-colors cursor-pointer"
              title="Fechar aviso"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Operating Hours Alert inside Active Chat (if closed) */}
      {!operatingStatus.isOpen && (
        <div className="bg-amber-500/10 border-b border-amber-500/20 px-4 py-2 text-amber-900 text-[11px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span className="truncate">
              <strong>Fora do Expediente:</strong> {operatingStatus.nextOpenText || operatingStatus.scheduleText}
            </span>
          </div>
          <span className="text-[10px] bg-amber-200 text-amber-950 px-2 py-0.5 rounded-full font-bold shrink-0">
            {operatingStatus.scheduleText}
          </span>
        </div>
      )}

      {syncError && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-800 text-[11px] sm:text-xs px-4 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-amber-600">⚠️ Conexão em Contingência Local:</span>
            <span>Mensagens salvas localmente no navegador por instabilidade de rede ou permissão ({syncError})</span>
          </div>
          <button 
            onClick={() => setSyncError(null)} 
            className="text-amber-500 hover:text-amber-700 font-bold px-1.5 py-0.5 hover:bg-amber-100 rounded cursor-pointer text-xs"
          >
            Dispensar
          </button>
        </div>
      )}

      {uploadError && (
        <div className="bg-rose-50 border-b border-rose-200 text-rose-800 text-[11px] sm:text-xs px-4 py-2 flex items-center justify-between gap-2">
          <span>⚠️ {uploadError}</span>
          <button 
            onClick={() => setUploadError(null)} 
            className="text-rose-500 hover:text-rose-700 font-bold px-1.5 py-0.5 hover:bg-rose-100 rounded cursor-pointer text-xs"
          >
            Dispensar
          </button>
        </div>
      )}

      {/* Messages Scroll Area */}
      <div ref={clientMessagesContainerRef} className="grow overflow-y-auto p-3 sm:p-5 space-y-3.5 sm:space-y-4 bg-slate-50/50" id="messages-stream">
        
        {/* Welcome indicator */}
        <div className="text-center py-2 text-xs text-slate-400">
          Início do histórico de chat instantâneo - CRM
        </div>

        {messages.map((m) => {
          const isMe = m.senderType === 'client';
          const hasImage = !!m.imageUrl;
          const hasAudio = !!m.audioUrl;
          const hasVideo = !!m.videoUrl;
          const sellerPhoto = m.senderAvatar || resolvedSellerAvatar || activeChat?.sellerAvatar;

          return (
            <div
              key={m.id}
              className={`flex gap-2.5 ${isMe ? 'justify-end' : 'justify-start'} animate-fade-in items-end`}
            >
              {/* Seller Avatar Thumbnail next to seller message */}
              {!isMe && (
                <div className="w-8 h-8 rounded-full border border-slate-200 overflow-hidden shrink-0 bg-indigo-100 flex items-center justify-center mb-1 shadow-sm">
                  {sellerPhoto ? (
                    <img 
                      src={sellerPhoto} 
                      referrerPolicy="no-referrer" 
                      alt={m.senderName} 
                      className="w-full h-full object-cover" 
                    />
                  ) : (
                    <User className="w-4 h-4 text-indigo-600" />
                  )}
                </div>
              )}

              <div className={`flex flex-col ${isMe ? 'items-end' : 'items-start'} max-w-[85%]`}>
                <div className="text-[10px] text-slate-400 font-bold px-1 mb-0.5 uppercase tracking-wide flex items-center gap-1">
                  <span>{isMe ? 'Você' : m.senderName}</span>
                  {!isMe && m.senderName !== 'Sistema' && (
                    <span className="text-[9px] text-emerald-600 bg-emerald-50 px-1 py-0.2 rounded font-semibold border border-emerald-100">
                      ✓ Atendente
                    </span>
                  )}
                </div>

                <div
                  className={`rounded-2xl text-sm leading-relaxed overflow-hidden shadow-sm ${
                    isMe
                      ? 'bg-indigo-600 text-white rounded-br-none shadow-indigo-600/10'
                      : 'bg-white text-slate-800 rounded-bl-none border border-slate-200/80 shadow-slate-200/40'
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
                      {m.text && m.text !== '📷 Foto enviada' && m.text !== '📷 Foto' && (
                        <p className="px-2 py-1 text-xs">{m.text}</p>
                      )}
                    </div>
                  )}

                  {hasAudio && (
                    <div key={`audio-${m.id}-${m.downloadUnlocked ? 'unlocked' : 'locked'}`}>
                      <AudioMessagePlayer
                        audioUrl={m.audioUrl!}
                        duration={m.audioDuration}
                        isMe={isMe}
                        isStudioDelivery={Boolean(m.deliveryId || m.downloadUnlocked || (isStudioCompany && m.isStudioDelivery !== false))}
                        downloadUnlocked={Boolean(m.downloadUnlocked)}
                        title={m.text !== '🎤 Mensagem de Voz' ? m.text : undefined}
                        downloadUrl={m.downloadUnlocked ? m.audioUrl : null}
                        fileName={m.fileName || (isStudioCompany ? 'Audio_Final_Bossa.mp3' : 'Audio_Atendimento.mp3')}
                      />
                    </div>
                  )}

                  {hasVideo && (
                    <div key={`video-${m.id}-${m.downloadUnlocked ? 'unlocked' : 'locked'}`} className="space-y-2 min-w-[240px] max-w-sm">
                      <div className="rounded-xl overflow-hidden bg-black/60 relative border border-slate-200">
                        <ResolvedVideoPlayer
                          src={m.videoUrl!}
                          className="w-full max-h-60 object-contain rounded-xl"
                        />
                      </div>

                      {m.text && (
                        <p className="text-xs font-semibold px-1">{m.text}</p>
                      )}

                      {/* STUDIO EXCLUSIVE: Prévia / Download de Vídeo para o Cliente */}
                      {Boolean(m.deliveryId || m.downloadUnlocked || (isStudioCompany && m.isStudioDelivery !== false)) && (
                        <div className="pt-1.5 border-t border-slate-200/80">
                          {m.downloadUnlocked ? (
                            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5 flex items-center justify-between gap-2 shadow-xs">
                              <div className="flex items-center gap-1.5 truncate">
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                                <span className="text-xs font-bold text-emerald-900 truncate">Vídeo Aprovado & Pago!</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => downloadMediaFile(m.videoUrl!, m.fileName || (isStudioCompany ? 'Video_Final_Bossa.mp4' : 'Video_Atendimento.mp4'))}
                                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs rounded-lg transition-all flex items-center gap-1.5 shadow-sm shrink-0 cursor-pointer"
                                title="Baixar vídeo em alta resolução"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Baixar Vídeo</span>
                              </button>
                            </div>
                          ) : (
                            <div className="bg-amber-50/90 border border-amber-200/80 rounded-xl p-2.5 flex items-center gap-2">
                              <Lock className="w-4 h-4 text-amber-600 shrink-0" />
                              <p className="text-[11px] text-amber-950 font-medium leading-tight">
                                Modo Prévia: assista à demonstração. O download será liberado após o pagamento.
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {!hasImage && !hasAudio && !hasVideo && m.text}

                  {/* Message timestamp: date and time */}
                  {m.createdAt && (
                    <div
                      className={`text-[10px] mt-1.5 flex items-center gap-1 font-mono select-none ${
                        isMe ? 'text-indigo-200 justify-end' : 'text-slate-400 justify-end'
                      }`}
                    >
                      <Clock className="w-3 h-3 opacity-75 shrink-0" />
                      <span>{formatMessageDateTime(m.createdAt)}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Closed chat alert overlay inside stream */}
        {activeChat?.status === ChatStatus.CLOSED && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-center space-y-3 mt-4">
            <p className="text-xs text-slate-500 font-semibold">
              Este atendimento foi fechado e resolvido pelo Vendedor {activeChat.sellerName || 'Atendente'}.
            </p>
            <button
              onClick={clearChatSession}
              className="inline-flex items-center gap-1 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg transition-all shadow-md shadow-indigo-150 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Desejo Abrir Outra Conversa</span>
            </button>
          </div>
        )}
      </div>

      {/* Active Messaging input footer */}
      {activeChat?.status !== ChatStatus.CLOSED && (
        <div className="bg-slate-50 border-t border-slate-200 p-2.5 sm:p-3 shrink-0">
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

          {/* Audio recording in progress bar */}
          {isRecording ? (
            <div className="flex items-center gap-2 bg-rose-50 border border-rose-200 p-2 rounded-2xl shadow-sm animate-fade-in">
              <div className="flex items-center gap-2 grow px-2">
                <span className="w-3 h-3 rounded-full bg-rose-600 animate-ping shrink-0" />
                <span className="text-xs font-bold text-rose-700 font-mono flex items-center gap-1.5">
                  <Mic className="w-4 h-4 text-rose-600 animate-pulse" />
                  <span>Gravando áudio: {formattedTime}</span>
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
                className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white rounded-xl shadow-md shadow-rose-200 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
              >
                {isUploadingAudio ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    <span>Enviar</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <form onSubmit={handleSendMessage} className="flex flex-col gap-2">
              {/* Linha 1: Campo de digitação em largura total + Botão Enviar */}
              <div className="flex items-end gap-2 w-full">
                <textarea
                  rows={2}
                  required
                  value={currentMessage}
                  onChange={(e) => setCurrentMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      if (currentMessage.trim()) {
                        handleSendMessage(e as any);
                      }
                    }
                  }}
                  placeholder={
                    isUploadingImage 
                      ? "Enviando imagem..." 
                      : isUploadingAudio 
                      ? "Enviando áudio..." 
                      : "Digite sua mensagem..."
                  }
                  className="w-full min-w-0 flex-1 py-2 px-3.5 text-base sm:text-sm text-slate-800 bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 resize-none leading-snug"
                />

                <button
                  type="submit"
                  disabled={isUploadingImage || isUploadingAudio}
                  title="Enviar mensagem"
                  className="h-[46px] px-3.5 sm:px-4 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl shadow-md shadow-indigo-100 transition-colors flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50 font-bold text-xs"
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">Enviar</span>
                </button>
              </div>

              {/* Linha 2: Botões de mídia abaixo para não espremer a caixa de texto em telas pequenas */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {/* Photo / Image attach button */}
                <button
                  type="button"
                  disabled={isUploadingImage || isUploadingAudio}
                  onClick={() => imageInputRef.current?.click()}
                  title="Enviar foto do celular ou computador (ImgBB)"
                  className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 active:bg-indigo-100 rounded-xl transition-all flex items-center gap-1.5 shrink-0 border border-slate-200 bg-white cursor-pointer disabled:opacity-50"
                >
                  {isUploadingImage ? (
                    <Loader2 className="w-4 h-4 text-indigo-600 animate-spin" />
                  ) : (
                    <Camera className="w-4 h-4 text-indigo-600" />
                  )}
                  <span>Foto</span>
                </button>

                {/* Microphone / Record Audio button */}
                <button
                  type="button"
                  disabled={isUploadingImage || isUploadingAudio}
                  onClick={startRecording}
                  title="Gravar mensagem de voz no microfone"
                  className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-rose-600 hover:bg-rose-50 active:bg-rose-100 rounded-xl transition-all flex items-center gap-1.5 shrink-0 border border-slate-200 bg-white cursor-pointer disabled:opacity-50"
                >
                  <Mic className="w-4 h-4 text-rose-500" />
                  <span>Voz</span>
                </button>

                {/* MP3 / Audio File from Computer or Phone */}
                <button
                  type="button"
                  disabled={isUploadingImage || isUploadingAudio}
                  onClick={() => audioFileInputRef.current?.click()}
                  title="Enviar arquivo de áudio ou MP3 do computador/celular"
                  className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-purple-600 hover:bg-purple-50 active:bg-purple-100 rounded-xl transition-all flex items-center gap-1.5 shrink-0 border border-slate-200 bg-white cursor-pointer disabled:opacity-50"
                >
                  <Music className="w-4 h-4 text-purple-600" />
                  <span>MP3 / Áudio</span>
                </button>
              </div>
            </form>
          )}

          {isUploadingAudio && (
            <p className="text-[11px] text-indigo-600 font-medium mt-1 flex items-center gap-1 px-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Processando áudio... Aguarde.</span>
            </p>
          )}
          {isUploadingImage && (
            <p className="text-[11px] text-indigo-600 font-medium mt-1 flex items-center gap-1 px-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Hospedando foto no ImgBB... Aguarde.</span>
            </p>
          )}
        </div>
      )}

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
                <span>Foto em Alta Resolução</span>
              </span>
              <div className="flex items-center gap-2">
                <a
                  href={previewImageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-300 hover:text-white transition-colors"
                  title="Abrir imagem original"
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

    </div>
  );
}
