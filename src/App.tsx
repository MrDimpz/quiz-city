import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BroadcastMode,
  ChatMessage,
  ChromaBackdrop,
  CityThemeId,
  GamePhase,
  PieceDropCommand,
  PlayerPlot,
  Question,
  RoundSubmission,
  RoundWinner,
} from './types/game';
import { CITY_THEMES } from './three/themes';
import {
  BUILTIN_QUESTIONS,
  CHAT_HYPE_REACTIONS,
  PLOT_PALETTE,
  SIMULATED_VIEWERS,
  isAnswerCorrect,
  loadCustomQuestions,
  saveCustomQuestions,
  shuffleQuestions,
} from './data/quizBank';
import { soundEngine } from './audio/soundEngine';
import { CityViewport } from './components/CityViewport';
import { TopHudBar } from './components/TopHudBar';
import { StageOverlayCard } from './components/StageOverlayCard';
import { BottomControlDock } from './components/BottomControlDock';
import { ChatSimulatorDrawer } from './components/ChatSimulatorDrawer';
import { QuestionEditorModal } from './components/QuestionEditorModal';

const SESSION_LENGTH = 20;
const QUESTION_DURATION_SEC = 15;
const REVEAL_DURATION_SEC = 5.4;
const LEADERBOARD_DURATION_SEC = 4.0;
const LETTERS = ['A', 'B', 'C', 'D'] as const;

export default function App() {
  // Question Bank (520 built-in + persisted custom questions)
  const [customQuestions, setCustomQuestions] = useState<Question[]>(() =>
    loadCustomQuestions(),
  );
  const seenBuiltInIdsRef = useRef<Set<string>>(new Set());
  const [sessionQuestions, setSessionQuestions] = useState<Question[]>(() =>
    shuffleQuestions([...loadCustomQuestions(), ...BUILTIN_QUESTIONS], SESSION_LENGTH),
  );

  // Core Game Loop State
  const [phase, setPhase] = useState<GamePhase>('LOBBY');
  const [questionIndex, setQuestionIndex] = useState(0);
  const [timeRemaining, setTimeRemaining] = useState(QUESTION_DURATION_SEC);
  const [isPaused, setIsPaused] = useState(false);
  const [showChoices, setShowChoices] = useState(true);

  // City & Player Plots State
  const [gridSize, setGridSize] = useState<4 | 5>(4);
  const [plots, setPlots] = useState<PlayerPlot[]>([]);
  const [dropQueue, setDropQueue] = useState<PieceDropCommand[]>([]);
  const [resetSignal, setResetSignal] = useState(0);
  const [roundWinners, setRoundWinners] = useState<RoundWinner[]>([]);

  // Live Chat & Human Player State
  const [username, setUsername] = useState('BuilderYou');
  const [chatOpen, setChatOpen] = useState(false);
  const [autoChatEnabled, setAutoChatEnabled] = useState(true);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [humanSubmittedAnswer, setHumanSubmittedAnswer] = useState<string | null>(
    null,
  );
  const [feedbackBanner, setFeedbackBanner] = useState<{
    text: string;
    tone: 'success' | 'info' | 'warn';
  } | null>(null);

  // Broadcast & Visual Preferences
  const [themeId, setThemeId] = useState<CityThemeId>('blueprint-cream');
  const [broadcastMode, setBroadcastMode] = useState<BroadcastMode>('16:9');
  const [chromaBackdrop, setChromaBackdrop] =
    useState<ChromaBackdrop>('checker');
  const [showBlueprintGrid, setShowBlueprintGrid] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);

  // Refs for real-time timers & round submissions without stale closures
  const roundStartRef = useRef<number>(performance.now());
  const roundSubmissionsRef = useRef<Map<string, RoundSubmission>>(new Map());
  const plotsRef = useRef<PlayerPlot[]>(plots);
  plotsRef.current = plots;
  const gridSizeRef = useRef<4 | 5>(gridSize);
  gridSizeRef.current = gridSize;
  const lastTickSecondRef = useRef<number>(QUESTION_DURATION_SEC);
  const simTimeoutsRef = useRef<number[]>([]);
  const feedbackTimerRef = useRef<number | null>(null);

  const currentQuestion: Question | null =
    sessionQuestions[questionIndex] ?? null;

  const targetCityPieces = gridSize * gridSize * 10; // 160 pieces for 4x4, 250 for 5x5
  const totalPiecesPlaced = useMemo(
    () => plots.reduce((acc, p) => acc + p.pieces, 0),
    [plots],
  );

  const topPlayers = useMemo(
    () =>
      [...plots].sort((a, b) => {
        if (b.pieces !== a.pieces) return b.pieces - a.pieces;
        return b.goldenPieces - a.goldenPieces;
      }),
    [plots],
  );

  const showFeedback = useCallback(
    (text: string, tone: 'success' | 'info' | 'warn' = 'info') => {
      setFeedbackBanner({ text, tone });
      if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = window.setTimeout(() => {
        setFeedbackBanner(null);
      }, 2800);
    },
    [],
  );

  const appendChat = useCallback((msg: Omit<ChatMessage, 'id' | 'timestamp'>) => {
    setMessages((prev) => {
      const next: ChatMessage[] = [
        ...prev.slice(-79),
        {
          ...msg,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: Date.now(),
        },
      ];
      return next;
    });
  }, []);

  const clearSimTimeouts = useCallback(() => {
    simTimeoutsRef.current.forEach((id) => window.clearTimeout(id));
    simTimeoutsRef.current = [];
  }, []);

  /**
   * Assigns an existing plot or claims the next available open plot (auto-expanding 4x4 -> 5x5 if >16 players).
   */
  const ensurePlayerPlot = useCallback(
    (
      rawName: string,
      preferredColor?: { colorHex: string; accentHex: string },
      isHuman = false,
    ): PlayerPlot | null => {
      const cleanName = rawName.trim() || 'Builder';
      const existing = plotsRef.current.find(
        (p) => p.username.toLowerCase() === cleanName.toLowerCase(),
      );
      if (existing) return existing;

      let activeGrid = gridSizeRef.current;
      let maxPlots = activeGrid * activeGrid;

      if (plotsRef.current.length >= maxPlots) {
        if (activeGrid === 4) {
          activeGrid = 5;
          maxPlots = 25;
          gridSizeRef.current = 5;
          setGridSize(5);
        } else {
          return null; // Full 25-player city
        }
      }

      const usedIndices = new Set(plotsRef.current.map((p) => p.plotIndex));
      // Prefer claiming center-out spiral order so the city grows organically from downtown!
      const center = (activeGrid - 1) / 2;
      const openSlots: number[] = [];
      for (let i = 0; i < maxPlots; i++) {
        if (!usedIndices.has(i)) openSlots.push(i);
      }
      openSlots.sort((a, b) => {
        const ra = Math.floor(a / activeGrid);
        const ca = a % activeGrid;
        const rb = Math.floor(b / activeGrid);
        const cb = b % activeGrid;
        const da = Math.hypot(ra - center, ca - center);
        const db = Math.hypot(rb - center, cb - center);
        return da - db;
      });

      const plotIndex = openSlots[0];
      if (plotIndex === undefined) return null;

      const palette =
        preferredColor ?? PLOT_PALETTE[plotIndex % PLOT_PALETTE.length];
      const newPlot: PlayerPlot = {
        plotIndex,
        row: Math.floor(plotIndex / activeGrid),
        col: plotIndex % activeGrid,
        username: cleanName,
        avatarInitial: cleanName.charAt(0).toUpperCase(),
        colorHex: palette.colorHex,
        accentHex: palette.accentHex,
        pieces: 0,
        goldenPieces: 0,
        fastestAnswerMs: null,
        correctStreak: 0,
        lastUpdatedAt: Date.now(),
        isHuman,
      };

      const nextPlots = [...plotsRef.current, newPlot];
      plotsRef.current = nextPlots;
      setPlots(nextPlots);
      return newPlot;
    },
    [],
  );

  /**
   * Handles a live answer submission (from either Direct Play Bar or Simulated Live Chat).
   */
  const recordSubmission = useCallback(
    (
      rawUsername: string,
      answerText: string,
      isHuman: boolean,
      viewerColors?: { colorHex: string; accentHex: string },
    ) => {
      const cleanName = rawUsername.trim() || 'BuilderYou';
      const cleanAnswer = answerText.trim();
      if (!cleanAnswer) return;

      if (isHuman) soundEngine.unlock();

      // In LOBBY, typing immediately claims a plot and snaps Level 1 Foundation!
      if (phase === 'LOBBY') {
        const existed = plotsRef.current.some(
          (p) => p.username.toLowerCase() === cleanName.toLowerCase(),
        );
        const plot = ensurePlayerPlot(cleanName, viewerColors, isHuman);
        if (!plot) {
          if (isHuman) showFeedback('All 25 city plots are claimed!', 'warn');
          return;
        }

        if (!existed || plot.pieces === 0) {
          const updatedPlots = plotsRef.current.map((p) =>
            p.plotIndex === plot.plotIndex
              ? { ...p, pieces: Math.max(p.pieces, 1), lastUpdatedAt: Date.now() }
              : p,
          );
          plotsRef.current = updatedPlots;
          setPlots(updatedPlots);
          setDropQueue((q) => [
            ...q,
            {
              id: `lobby-${plot.plotIndex}-${Date.now()}`,
              plotIndex: plot.plotIndex,
              newPieces: 1,
              isGolden: false,
              colorHex: plot.colorHex,
              accentHex: plot.accentHex,
              delayMs: 0,
            },
          ]);
          appendChat({
            username: plot.username,
            colorHex: plot.colorHex,
            text: `${cleanAnswer} — claimed a foundation plot!`,
            status: 'correct',
            isHuman,
          });
          if (isHuman) {
            showFeedback(
              `Plot claimed for ${plot.username}! Foundation slab snapped in.`,
              'success',
            );
          }
        } else {
          appendChat({
            username: plot.username,
            colorHex: plot.colorHex,
            text: cleanAnswer,
            isHuman,
          });
        }
        return;
      }

      // During QUESTION phase, capture one locked-in answer per player per round
      if (phase !== 'QUESTION' || !currentQuestion) {
        if (isHuman) {
          appendChat({
            username: cleanName,
            colorHex: viewerColors?.colorHex ?? '#4f46e5',
            text: cleanAnswer,
            isHuman: true,
          });
        }
        return;
      }

      const key = cleanName.toLowerCase();
      if (roundSubmissionsRef.current.has(key)) {
        if (isHuman) {
          showFeedback('Answer already locked in for this round!', 'info');
        }
        return;
      }

      const plot = ensurePlayerPlot(cleanName, viewerColors, isHuman);
      const elapsedMs = Math.max(
        180,
        Math.round(performance.now() - roundStartRef.current),
      );
      const correct = isAnswerCorrect(cleanAnswer, currentQuestion);

      roundSubmissionsRef.current.set(key, {
        username: plot?.username ?? cleanName,
        answerText: cleanAnswer,
        isCorrect: correct,
        elapsedMs,
        isHuman,
      });

      appendChat({
        username: plot?.username ?? cleanName,
        colorHex: plot?.colorHex ?? viewerColors?.colorHex ?? '#4f46e5',
        text: cleanAnswer,
        status: 'pending',
        isHuman,
      });

      soundEngine.playSubmitPop(isHuman);

      if (isHuman) {
        setHumanSubmittedAnswer(cleanAnswer);
        showFeedback(
          `Locked in "${cleanAnswer}" (${(elapsedMs / 1000).toFixed(1)}s) — waiting for reveal!`,
          'info',
        );
      }
    },
    [phase, currentQuestion, ensurePlayerPlot, appendChat, showFeedback],
  );

  /**
   * Resolves the QUESTION round into REVEAL & BUILD:
   * - Awards +1 piece to every player who answered right
   * - Awards Fastest Answerer a shimmering Golden Bonus Piece (+1 extra = +2 total!)
   * - Queues staggered 3D spring-bounce piece drops!
   */
  const resolveQuestionRound = useCallback(() => {
    clearSimTimeouts();
    const subs = Array.from(roundSubmissionsRef.current.values());
    const correctSubs = subs
      .filter((s) => s.isCorrect)
      .sort((a, b) => a.elapsedMs - b.elapsedMs);

    const winners: RoundWinner[] = [];
    const drops: PieceDropCommand[] = [];
    const updatedMap = new Map(
      plotsRef.current.map((p) => [p.username.toLowerCase(), { ...p }]),
    );

    correctSubs.forEach((sub, idx) => {
      const key = sub.username.toLowerCase();
      const plot = updatedMap.get(key);
      if (!plot) return;

      const isFastest = idx === 0;
      const gain = isFastest ? 2 : 1;
      plot.pieces += gain;
      if (isFastest) plot.goldenPieces += 1;
      plot.correctStreak += 1;
      plot.lastUpdatedAt = Date.now();
      if (
        plot.fastestAnswerMs === null ||
        sub.elapsedMs < plot.fastestAnswerMs
      ) {
        plot.fastestAnswerMs = sub.elapsedMs;
      }

      winners.push({
        username: plot.username,
        plotIndex: plot.plotIndex,
        elapsedMs: sub.elapsedMs,
        isFastest,
        newLevel: plot.pieces,
        colorHex: plot.colorHex,
      });

      drops.push({
        id: `drop-q${questionIndex}-${plot.plotIndex}-${Date.now()}`,
        plotIndex: plot.plotIndex,
        newPieces: plot.pieces,
        isGolden: isFastest,
        colorHex: plot.colorHex,
        accentHex: plot.accentHex,
        delayMs: idx * 175,
      });
    });

    // Reset streak for players who answered wrong
    subs
      .filter((s) => !s.isCorrect)
      .forEach((sub) => {
        const plot = updatedMap.get(sub.username.toLowerCase());
        if (plot) plot.correctStreak = 0;
      });

    const nextPlots = Array.from(updatedMap.values());
    plotsRef.current = nextPlots;
    setPlots(nextPlots);
    setRoundWinners(winners);

    // Update pending chat badges with checkmarks / golden stars
    const winnerLookup = new Map(
      winners.map((w) => [w.username.toLowerCase(), w]),
    );
    setMessages((prev) =>
      prev.map((m) => {
        if (m.status !== 'pending') return m;
        const w = winnerLookup.get(m.username.toLowerCase());
        if (w) return { ...m, status: w.isFastest ? 'fastest' : 'correct' };
        return { ...m, status: 'wrong' };
      }),
    );

    if (drops.length > 0) {
      setDropQueue((q) => [...q, ...drops]);
    }

    // Audio & human feedback
    soundEngine.playRevealChord();
    const humanSub = subs.find((s) => s.isHuman);
    if (humanSub) {
      if (humanSub.isCorrect) {
        const hw = winnerLookup.get(humanSub.username.toLowerCase());
        showFeedback(
          hw?.isFastest
            ? 'Fastest answer! +2 pieces with Golden Bonus!'
            : 'Correct! Your puzzle piece is snapping in!',
          'success',
        );
      } else {
        soundEngine.playWrongKnock();
        showFeedback('Missed that one — get ready for the next piece!', 'warn');
      }
    }

    // Schedule a couple natural chat hype reactions during REVEAL
    if (autoChatEnabled && winners.length > 0) {
      const hypeId = window.setTimeout(() => {
        const viewer =
          SIMULATED_VIEWERS[
            Math.floor(Math.random() * SIMULATED_VIEWERS.length)
          ];
        const line =
          CHAT_HYPE_REACTIONS[
            Math.floor(Math.random() * CHAT_HYPE_REACTIONS.length)
          ];
        appendChat({
          username: viewer.username,
          colorHex: viewer.colorHex,
          text: line,
        });
      }, 1400);
      simTimeoutsRef.current.push(hypeId);
    }

    setPhase('REVEAL');
    setTimeRemaining(REVEAL_DURATION_SEC);
  }, [
    clearSimTimeouts,
    questionIndex,
    autoChatEnabled,
    appendChat,
    showFeedback,
  ]);

  /**
   * Starts a fresh Question round.
   */
  const beginQuestionRound = useCallback(
    (nextIdx: number) => {
      clearSimTimeouts();
      roundSubmissionsRef.current.clear();
      roundStartRef.current = performance.now();
      lastTickSecondRef.current = QUESTION_DURATION_SEC;
      setQuestionIndex(nextIdx);
      setHumanSubmittedAnswer(null);
      setRoundWinners([]);
      setPhase('QUESTION');
      setTimeRemaining(QUESTION_DURATION_SEC);
      setIsPaused(false);

      const q = sessionQuestions[nextIdx];
      if (q) {
        appendChat({
          username: 'Host',
          colorHex: '#4f46e5',
          text: `Question ${nextIdx + 1} / ${sessionQuestions.length} · ${q.category}`,
          status: 'system',
        });
      }
    },
    [clearSimTimeouts, sessionQuestions, appendChat],
  );

  /**
   * Starts the 20-question city session from Lobby.
   */
  const handleStartGame = useCallback(() => {
    soundEngine.unlock();
    // Keep custom questions first, fill remaining slots with unseen shuffled built-in questions
    const customSlice = shuffleQuestions(
      customQuestions,
      Math.min(customQuestions.length, SESSION_LENGTH),
    );
    const remaining = SESSION_LENGTH - customSlice.length;

    let builtInDeck: Question[] = [];
    if (remaining > 0) {
      const unseen = BUILTIN_QUESTIONS.filter(
        (q) => !seenBuiltInIdsRef.current.has(q.id),
      );
      if (unseen.length >= remaining) {
        builtInDeck = shuffleQuestions(unseen, remaining);
      } else {
        // Use remaining unseen questions, then reset history and top up without duplicates
        const unseenIds = new Set(unseen.map((q) => q.id));
        const recycledPool = BUILTIN_QUESTIONS.filter(
          (q) => !unseenIds.has(q.id),
        );
        seenBuiltInIdsRef.current.clear();
        builtInDeck = [
          ...shuffleQuestions(unseen, unseen.length),
          ...shuffleQuestions(recycledPool, remaining - unseen.length),
        ];
      }
      builtInDeck.forEach((q) => seenBuiltInIdsRef.current.add(q.id));
    }

    const deck = [...customSlice, ...builtInDeck];

    setSessionQuestions(deck);
    roundSubmissionsRef.current.clear();
    roundStartRef.current = performance.now();
    lastTickSecondRef.current = QUESTION_DURATION_SEC;
    setQuestionIndex(0);
    setHumanSubmittedAnswer(null);
    setRoundWinners([]);
    setPhase('QUESTION');
    setTimeRemaining(QUESTION_DURATION_SEC);
    setIsPaused(false);

    if (deck[0]) {
      appendChat({
        username: 'Host',
        colorHex: '#4f46e5',
        text: `Session started! Question 1 / ${deck.length} · ${deck[0].category}`,
        status: 'system',
      });
    }
  }, [customQuestions, appendChat]);

  /**
   * Resets the entire 3D city back to hollow "Missing Piece" cutouts.
   */
  const handleResetCity = useCallback(
    (startImmediately = false) => {
      clearSimTimeouts();
      roundSubmissionsRef.current.clear();
      plotsRef.current = [];
      setPlots([]);
      setDropQueue([]);
      setRoundWinners([]);
      setHumanSubmittedAnswer(null);
      setMessages([]);
      setResetSignal((n) => n + 1);
      setIsPaused(false);
      setPhase('LOBBY');
      setQuestionIndex(0);
      setTimeRemaining(QUESTION_DURATION_SEC);

      if (startImmediately) {
        window.setTimeout(() => handleStartGame(), 80);
      }
    },
    [clearSimTimeouts, handleStartGame],
  );

  /**
   * Triggers a wave of simulated live-chat answers (used both by Auto-Chat and the "Trigger Chat Burst" button).
   */
  const triggerChatBurst = useCallback(
    (count = 6) => {
      soundEngine.unlock();
      // Pick viewers who haven't submitted in this round yet
      const available = SIMULATED_VIEWERS.filter(
        (v) => !roundSubmissionsRef.current.has(v.username.toLowerCase()),
      );
      if (available.length === 0) return;

      const shuffled = [...available].sort(() => Math.random() - 0.5);
      const chosen = shuffled.slice(0, Math.min(count, shuffled.length));

      chosen.forEach((viewer, idx) => {
        const delay = 120 + idx * 190 + Math.random() * 180;
        const tid = window.setTimeout(() => {
          if (phase === 'LOBBY') {
            recordSubmission(
              viewer.username,
              'Ready to build!',
              false,
              viewer,
            );
            return;
          }
          if (phase !== 'QUESTION' || !currentQuestion) return;

          const answersRight = Math.random() < viewer.skill;
          let text = '';
          if (answersRight) {
            const style = Math.random();
            if (style < 0.45) {
              text = LETTERS[currentQuestion.answerIndex];
            } else if (style < 0.65) {
              text = String(currentQuestion.answerIndex + 1);
            } else {
              text = currentQuestion.choices[currentQuestion.answerIndex];
            }
          } else {
            const wrongIndices = [0, 1, 2, 3].filter(
              (i) => i !== currentQuestion.answerIndex,
            );
            const wrongIdx =
              wrongIndices[Math.floor(Math.random() * wrongIndices.length)];
            text =
              Math.random() < 0.55
                ? LETTERS[wrongIdx]
                : currentQuestion.choices[wrongIdx];
          }
          recordSubmission(viewer.username, text, false, viewer);
        }, delay);
        simTimeoutsRef.current.push(tid);
      });
    },
    [phase, currentQuestion, recordSubmission],
  );

  // Schedule organic real-time simulated live chat during each QUESTION round when Auto-Chat is enabled
  useEffect(() => {
    if (phase !== 'QUESTION' || !autoChatEnabled || !currentQuestion || isPaused) {
      return;
    }

    const waveCount = 7 + Math.floor(Math.random() * 5); // 7 to 11 viewers answer naturally
    const shuffled = [...SIMULATED_VIEWERS].sort(() => Math.random() - 0.5);
    const participants = shuffled.slice(0, waveCount);

    participants.forEach((viewer) => {
      // Spread realistic viewer reaction latency between 1.6s and 12.8s
      const delayMs = 1600 + Math.random() * 11200;
      const tid = window.setTimeout(() => {
        if (roundSubmissionsRef.current.has(viewer.username.toLowerCase())) {
          return;
        }
        const answersRight = Math.random() < viewer.skill;
        let text = '';
        if (answersRight) {
          const r = Math.random();
          text =
            r < 0.45
              ? LETTERS[currentQuestion.answerIndex]
              : r < 0.65
                ? String(currentQuestion.answerIndex + 1)
                : currentQuestion.choices[currentQuestion.answerIndex];
        } else {
          const wrong = [0, 1, 2, 3].filter(
            (i) => i !== currentQuestion.answerIndex,
          );
          const pick = wrong[Math.floor(Math.random() * wrong.length)];
          text =
            Math.random() < 0.5 ? LETTERS[pick] : currentQuestion.choices[pick];
        }
        recordSubmission(viewer.username, text, false, viewer);
      }, delayMs);
      simTimeoutsRef.current.push(tid);
    });

    return () => clearSimTimeouts();
  }, [phase, questionIndex, autoChatEnabled, currentQuestion, isPaused, recordSubmission, clearSimTimeouts]);

  // Core smooth phase timer loop (100ms resolution)
  useEffect(() => {
    if (isPaused || phase === 'LOBBY' || phase === 'CITY_COMPLETE') {
      return;
    }

    const interval = window.setInterval(() => {
      setTimeRemaining((prev) => {
        const next = Math.max(0, prev - 0.1);

        // Countdown tick SFX during final 5 seconds of QUESTION
        if (phase === 'QUESTION') {
          const secCeil = Math.ceil(next);
          if (secCeil <= 5 && secCeil > 0 && secCeil !== lastTickSecondRef.current) {
            lastTickSecondRef.current = secCeil;
            soundEngine.playTick(secCeil <= 2);
          }
        }

        return next;
      });
    }, 100);

    return () => window.clearInterval(interval);
  }, [phase, isPaused]);

  // Phase transition watcher when timer reaches 0
  useEffect(() => {
    if (timeRemaining > 0 || isPaused) return;

    if (phase === 'QUESTION') {
      resolveQuestionRound();
    } else if (phase === 'REVEAL') {
      const isLastQuestion = questionIndex + 1 >= sessionQuestions.length;
      if (isLastQuestion) {
        setPhase('CITY_COMPLETE');
        soundEngine.playCityCompleteFanfare();
      } else {
        setPhase('LEADERBOARD');
        setTimeRemaining(LEADERBOARD_DURATION_SEC);
      }
    } else if (phase === 'LEADERBOARD') {
      beginQuestionRound(questionIndex + 1);
    }
  }, [
    timeRemaining,
    isPaused,
    phase,
    questionIndex,
    sessionQuestions.length,
    resolveQuestionRound,
    beginQuestionRound,
  ]);

  const handleTogglePause = () => {
    soundEngine.unlock();
    if (phase === 'LOBBY') {
      handleStartGame();
      return;
    }
    if (phase === 'CITY_COMPLETE') {
      handleResetCity(true);
      return;
    }
    setIsPaused((p) => !p);
  };

  const handleSkipQuestion = () => {
    soundEngine.unlock();
    if (phase === 'QUESTION') {
      resolveQuestionRound();
    } else if (phase === 'REVEAL') {
      if (questionIndex + 1 >= sessionQuestions.length) {
        setPhase('CITY_COMPLETE');
        soundEngine.playCityCompleteFanfare();
      } else {
        beginQuestionRound(questionIndex + 1);
      }
    } else if (phase === 'LEADERBOARD') {
      beginQuestionRound(questionIndex + 1);
    }
  };

  const handleToggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    soundEngine.setMuted(next);
  };

  const handleSaveCustomQuestions = (next: Question[]) => {
    setCustomQuestions(next);
    saveCustomQuestions(next);
  };

  const handleChangeGridSize = (nextSize: 4 | 5) => {
    if (nextSize === gridSize) return;
    // Only reset if shrinking below current player count; otherwise seamlessly expand
    if (nextSize < gridSize && plots.length > nextSize * nextSize) {
      gridSizeRef.current = nextSize;
      setGridSize(nextSize);
      handleResetCity(false);
    } else {
      gridSizeRef.current = nextSize;
      setGridSize(nextSize);
    }
  };

  const isVertical = broadcastMode === '9:16';
  const activeTheme = CITY_THEMES[themeId];

  return (
    <main
      className={`relative w-screen h-screen overflow-hidden flex items-center justify-center transition-colors duration-300 ${
        broadcastMode === 'chroma'
          ? chromaBackdrop === 'green'
            ? 'chroma-green'
            : 'chroma-checkerboard'
          : broadcastMode === '9:16'
            ? 'bg-slate-900 p-3'
            : ''
      }`}
      style={
        broadcastMode === '16:9'
          ? { backgroundColor: activeTheme.pageBgHex }
          : undefined
      }
    >
      {/* Broadcast Frame Container (Full 16:9 Landscape, Centered 9:16 Vertical TikTok/Shorts, or Transparent Chroma) */}
      <div
        className={`relative overflow-hidden transition-[width,height] duration-300 ${
          broadcastMode === '9:16'
            ? 'h-full aspect-[9/16] max-w-full rounded-[28px] border border-slate-700/80 shadow-2xl'
            : 'w-full h-full'
        }`}
        style={
          broadcastMode === '9:16'
            ? { backgroundColor: activeTheme.pageBgHex }
            : undefined
        }
      >
        {/* 3D Missing Piece Diorama Scene */}
        <CityViewport
          gridSize={gridSize}
          themeId={themeId}
          phase={phase}
          plots={plots}
          broadcastMode={broadcastMode}
          showBlueprintGrid={showBlueprintGrid}
          dropQueue={dropQueue}
          resetSignal={resetSignal}
          onDropsConsumed={() => setDropQueue([])}
        />

        {/* Persistent Compact Top HUD Bar */}
        <TopHudBar
          phase={phase}
          questionNumber={questionIndex + 1}
          totalQuestions={sessionQuestions.length}
          totalPiecesPlaced={totalPiecesPlaced}
          targetCityPieces={targetCityPieces}
          topPlayers={topPlayers}
          isVertical={isVertical}
        />

        {/* Phase-Aware Floating Stage Card (Lobby / Question / Reveal / Leaderboard / Podium) */}
        <StageOverlayCard
          phase={phase}
          question={currentQuestion}
          questionNumber={questionIndex + 1}
          totalQuestions={sessionQuestions.length}
          timeRemaining={timeRemaining}
          questionDuration={QUESTION_DURATION_SEC}
          isPaused={isPaused}
          showChoices={showChoices}
          onToggleShowChoices={() => setShowChoices((s) => !s)}
          onStartGame={handleStartGame}
          onSelectChoice={(idx) =>
            recordSubmission(username, LETTERS[idx], true)
          }
          onStartNewCity={() => handleResetCity(true)}
          onTriggerBurst={() => triggerChatBurst(7)}
          roundWinners={roundWinners}
          plots={plots}
          totalPiecesPlaced={totalPiecesPlaced}
          targetCityPieces={targetCityPieces}
          humanSubmittedAnswer={humanSubmittedAnswer}
          isVertical={isVertical}
        />

        {/* Toggleable Live Chat Simulator Side Panel */}
        <ChatSimulatorDrawer
          open={chatOpen}
          onClose={() => setChatOpen(false)}
          messages={messages}
          autoChatEnabled={autoChatEnabled}
          onToggleAutoChat={() => setAutoChatEnabled((v) => !v)}
          onTriggerBurst={() => triggerChatBurst(6)}
          compact={isVertical}
        />

        {/* Collapsible Unified Bottom Direct Play & Director Control Dock */}
        <BottomControlDock
          phase={phase}
          isPaused={isPaused}
          isMuted={isMuted}
          chatOpen={chatOpen}
          showBlueprintGrid={showBlueprintGrid}
          broadcastMode={broadcastMode}
          chromaBackdrop={chromaBackdrop}
          gridSize={gridSize}
          themeId={themeId}
          username={username}
          feedbackBanner={feedbackBanner}
          onUsernameChange={setUsername}
          onSubmitAnswer={(ans) => recordSubmission(username, ans, true)}
          onTogglePause={handleTogglePause}
          onSkipQuestion={handleSkipQuestion}
          onToggleMute={handleToggleMute}
          onToggleChat={() => setChatOpen((o) => !o)}
          onToggleBlueprintGrid={() => setShowBlueprintGrid((g) => !g)}
          onChangeBroadcastMode={setBroadcastMode}
          onToggleChromaBackdrop={() =>
            setChromaBackdrop((b) => (b === 'checker' ? 'green' : 'checker'))
          }
          onChangeGridSize={handleChangeGridSize}
          onChangeTheme={setThemeId}
          onOpenQuestionEditor={() => setEditorOpen(true)}
          onResetCity={() => handleResetCity(false)}
          isVertical={isVertical}
        />
      </div>

      {/* Custom Question Editor Modal */}
      <QuestionEditorModal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        builtInCount={BUILTIN_QUESTIONS.length}
        customQuestions={customQuestions}
        onSaveCustomQuestions={handleSaveCustomQuestions}
      />
    </main>
  );
}
