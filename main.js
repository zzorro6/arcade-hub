// --- Supabase config (fill in with your project values) ---
// TODO: Replace these with your own Supabase URL and anon key.
const SUPABASE_URL = "https://wokarixqtacrqkupudom.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Indva2FyaXhxdGFjcnFrdXB1ZG9tIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjM2MDA4NjAsImV4cCI6MjA3OTE3Njg2MH0.rJKRCRYyJnzMv2uAoQ4NqjGRbCSa3nvELedbJIOGyAk";

let supabaseClient = null;

if (SUPABASE_URL !== "https://YOUR-PROJECT.supabase.co") {
  supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

// ============================================
// ANTI-CHEAT SYSTEM
// ============================================
// Comprehensive bot detection and auto-ban for all games

const AntiCheat = {
  // Severity levels for auto-banning
  SEVERITY: {
    LOW: { score: 30, banDays: 0, warning: true },         // Warning only
    MEDIUM: { score: 50, banDays: 7, warning: true },      // 7 day ban
    HIGH: { score: 75, banDays: 30, warning: true },       // 30 day ban
    CRITICAL: { score: 100, banDays: 36500, warning: true } // Permanent ban (~100 years)
  },

  // Session tracking per game
  sessions: {},

  // Initialize a new anti-cheat session for a game
  createSession(gameType, matchId, playerId) {
    const sessionId = `${gameType}_${matchId}_${playerId}`;
    this.sessions[sessionId] = {
      gameType,
      matchId,
      playerId,
      startTime: Date.now(),
      clickIntervals: [],
      keyIntervals: [],
      actionTimestamps: [],
      suspicionScore: 0,
      flags: [],
      isFlagged: false,
      lastActionTime: 0
    };
    return sessionId;
  },

  // Get or create session
  getSession(gameType, matchId, playerId) {
    const sessionId = `${gameType}_${matchId}_${playerId}`;
    if (!this.sessions[sessionId]) {
      return this.createSession(gameType, matchId, playerId);
    }
    return sessionId;
  },

  // Record an action (click, keypress, etc.)
  recordAction(sessionId, actionType = 'click') {
    const session = this.sessions[sessionId];
    if (!session) return { allowed: true };

    const now = Date.now();
    const timeSinceLast = now - session.lastActionTime;

    if (session.lastActionTime > 0 && timeSinceLast > 0 && timeSinceLast < 2000) {
      if (actionType === 'click') {
        session.clickIntervals.push(timeSinceLast);
        if (session.clickIntervals.length > 30) session.clickIntervals.shift();
      } else {
        session.keyIntervals.push(timeSinceLast);
        if (session.keyIntervals.length > 30) session.keyIntervals.shift();
      }
      session.actionTimestamps.push(now);
      if (session.actionTimestamps.length > 100) session.actionTimestamps.shift();
    }

    session.lastActionTime = now;

    // Analyze if we have enough data
    if (session.clickIntervals.length >= 8 || session.keyIntervals.length >= 8) {
      return this.analyzePattern(sessionId);
    }

    return { allowed: true, suspicionScore: session.suspicionScore };
  },

  // Calculate statistical variance
  calculateStats(intervals) {
    if (intervals.length < 5) return { mean: 0, stdDev: 100, cv: 1 };
    
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const squaredDiffs = intervals.map(x => Math.pow(x - mean, 2));
    const variance = squaredDiffs.reduce((a, b) => a + b, 0) / intervals.length;
    const stdDev = Math.sqrt(variance);
    const cv = mean > 0 ? stdDev / mean : 1;
    
    return { mean, stdDev, cv };
  },

  // Analyze click/action patterns for bot behavior
  analyzePattern(sessionId) {
    const session = this.sessions[sessionId];
    if (!session) return { allowed: true };

    const intervals = session.clickIntervals.length > 0 ? session.clickIntervals : session.keyIntervals;
    const { mean, stdDev, cv } = this.calculateStats(intervals);

    let scoreIncrease = 0;
    let flags = [];

    // DETECTION RULES
    
    // 1. Extremely consistent timing (robotic)
    if (cv < 0.05 && mean < 200) {
      scoreIncrease += 40;
      flags.push('ROBOTIC_TIMING');
    } else if (cv < 0.08 && mean < 150) {
      scoreIncrease += 25;
      flags.push('SUSPICIOUS_CONSISTENCY');
    } else if (cv < 0.12 && mean < 120) {
      scoreIncrease += 15;
      flags.push('LOW_VARIANCE');
    }

    // 2. Impossibly fast actions
    if (mean < 30) {
      scoreIncrease += 50;
      flags.push('SUPERHUMAN_SPEED');
    } else if (mean < 50) {
      scoreIncrease += 30;
      flags.push('VERY_FAST');
    }

    // 3. Perfect timing precision
    if (stdDev < 3 && mean < 150) {
      scoreIncrease += 35;
      flags.push('MACHINE_PRECISION');
    } else if (stdDev < 8 && mean < 100) {
      scoreIncrease += 20;
      flags.push('HIGH_PRECISION');
    }

    // 4. Check for repeated exact intervals (auto-clicker signature)
    const intervalCounts = {};
    intervals.forEach(i => {
      const rounded = Math.round(i / 5) * 5; // Round to nearest 5ms
      intervalCounts[rounded] = (intervalCounts[rounded] || 0) + 1;
    });
    const maxRepeats = Math.max(...Object.values(intervalCounts));
    if (maxRepeats >= intervals.length * 0.7) {
      scoreIncrease += 45;
      flags.push('REPEATED_INTERVAL');
    }

    // Natural behavior reduces suspicion
    if (cv > 0.3 && stdDev > 25) {
      session.suspicionScore = Math.max(0, session.suspicionScore - 5);
    }

    // Update session
    session.suspicionScore += scoreIncrease;
    session.flags = [...new Set([...session.flags, ...flags])];

    // Check thresholds and take action
    if (!session.isFlagged) {
      for (const [level, config] of Object.entries(this.SEVERITY)) {
        if (session.suspicionScore >= config.score) {
          session.isFlagged = true;
          session.flagLevel = level;
          this.handleDetection(session, level, { mean, stdDev, cv, flags });
          break;
        }
      }
    }

    return {
      allowed: !session.isFlagged,
      suspicionScore: session.suspicionScore,
      flags: session.flags,
      flagLevel: session.flagLevel
    };
  },

  // Handle detection - log, warn, and auto-ban
  async handleDetection(session, severityLevel, evidence) {
    const config = this.SEVERITY[severityLevel];
    
    console.warn(`[ANTI-CHEAT] ${severityLevel} detection for ${session.playerId}`, evidence);

    // Log to database
    try {
      await supabaseClient.from('cheat_logs').insert({
        player_id: session.playerId,
        username: currentUser?.username || 'Unknown',
        reason: `${severityLevel}_DETECTION`,
        data: JSON.stringify({
          gameType: session.gameType,
          matchId: session.matchId,
          clickIntervals: session.clickIntervals.slice(-20),
          flags: session.flags,
          evidence,
          suspicionScore: session.suspicionScore
        }),
        lobby_id: session.matchId,
        severity: severityLevel,
        auto_banned: config.banDays > 0
      });
    } catch (e) {
      console.error('[ANTI-CHEAT] Log error:', e);
    }

    // Auto-ban if severity warrants it
    if (config.banDays > 0) {
      await this.autoBan(session.playerId, config.banDays, severityLevel, session.flags);
    }

    // Show warning
    if (config.warning) {
      this.showWarning(severityLevel, config.banDays);
    }
  },

  // Auto-ban a player
  async autoBan(playerId, days, reason, flags) {
    const banUntil = new Date();
    banUntil.setDate(banUntil.getDate() + days);
    const banReason = `Auto-ban: ${reason} - ${flags.join(', ')}`;
    const durationText = days >= 365 ? (days >= 36500 ? 'Permanent' : `${Math.floor(days/365)} year(s)`) : `${days} days`;

    try {
      // Update profile ban status
      const { data: profile } = await supabaseClient.from('profiles').select('ban_count').eq('id', playerId).single();
      
      await supabaseClient.from('profiles').update({
        banned_until: banUntil.toISOString(),
        ban_reason: banReason,
        ban_count: (profile?.ban_count || 0) + 1
      }).eq('id', playerId);

      // Log to ban history
      await supabaseClient.from('ban_history').insert({
        player_id: playerId,
        username: currentUser?.username || 'Unknown',
        banned_by: 'Anti-Cheat System',
        ban_reason: banReason,
        ban_duration: durationText,
        banned_until: banUntil.toISOString()
      });

      console.warn(`[ANTI-CHEAT] Auto-banned ${playerId} for ${durationText}`);
    } catch (e) {
      console.error('[ANTI-CHEAT] Ban error:', e);
    }
  },

  // Show warning UI
  showWarning(severity, banDays) {
    const existing = document.getElementById('anticheat-warning');
    if (existing) existing.remove();

    const warning = document.createElement('div');
    warning.id = 'anticheat-warning';
    warning.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.9);display:flex;align-items:center;justify-content:center;z-index:99999;';
    
    const durationText = banDays >= 36500 ? 'permanently' : banDays >= 365 ? `for ${Math.floor(banDays/365)} year(s)` : `for ${banDays} day${banDays > 1 ? 's' : ''}`;
    const banText = banDays > 0 
      ? `<div style="color:#fbbf24;margin-top:1rem;">Your account has been suspended ${durationText}.</div>
         <div style="color:#9ca3af;font-size:0.9rem;margin-top:0.5rem;">If you believe this is an error, you can submit an appeal.</div>
         <button onclick="AntiCheat.showAppealForm()" style="margin-top:1rem;background:#6366f1;color:white;border:none;padding:10px 24px;border-radius:8px;cursor:pointer;font-weight:bold;">Submit Appeal</button>`
      : `<div style="color:#fbbf24;margin-top:1rem;">This is a warning. Continued suspicious activity will result in a ban.</div>`;

    warning.innerHTML = `
      <div style="background:#1e293b;padding:2rem;border-radius:16px;text-align:center;max-width:500px;border:2px solid #dc2626;">
        <div style="font-size:3rem;">⚠️</div>
        <div style="color:#dc2626;font-size:1.5rem;font-weight:bold;margin-top:1rem;">Cheating Detected</div>
        <div style="color:#9ca3af;margin-top:1rem;">Our anti-cheat system has detected unusual activity that suggests the use of automated software or cheating tools.</div>
        ${banText}
        <button onclick="document.getElementById('anticheat-warning').remove()" style="margin-top:1rem;margin-left:0.5rem;background:#374151;color:white;border:none;padding:10px 24px;border-radius:8px;cursor:pointer;">Close</button>
      </div>
    `;
    document.body.appendChild(warning);
  },

  // Show appeal form
  showAppealForm() {
    const warning = document.getElementById('anticheat-warning');
    if (warning) warning.remove();

    const form = document.createElement('div');
    form.id = 'appeal-form';
    form.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.9);display:flex;align-items:center;justify-content:center;z-index:99999;';
    form.innerHTML = `
      <div style="background:#1e293b;padding:2rem;border-radius:16px;max-width:500px;width:90%;">
        <div style="color:white;font-size:1.3rem;font-weight:bold;margin-bottom:1rem;">📝 Submit Appeal</div>
        <div style="color:#9ca3af;font-size:0.9rem;margin-bottom:1rem;">
          Please explain why you believe the detection was incorrect. Include any relevant details about your setup (mouse type, accessibility tools, etc.)
        </div>
        <textarea id="appeal-reason" placeholder="Explain your situation..." style="width:100%;height:120px;background:#0f172a;border:1px solid #374151;border-radius:8px;padding:12px;color:white;resize:none;font-family:inherit;" onkeydown="event.stopPropagation()" onkeyup="event.stopPropagation()" onkeypress="event.stopPropagation()"></textarea>
        <div style="margin-top:1rem;display:flex;gap:0.5rem;">
          <button onclick="AntiCheat.submitAppeal()" style="flex:1;background:#22c55e;color:white;border:none;padding:12px;border-radius:8px;cursor:pointer;font-weight:bold;">Submit Appeal</button>
          <button onclick="document.getElementById('appeal-form').remove()" style="background:#374151;color:white;border:none;padding:12px 24px;border-radius:8px;cursor:pointer;">Cancel</button>
        </div>
      </div>
    `;
    document.body.appendChild(form);
  },

  // Submit appeal to database
  async submitAppeal() {
    const reason = document.getElementById('appeal-reason')?.value;
    if (!reason || reason.trim().length < 10) {
      alert('Please provide more detail in your appeal.');
      return;
    }

    try {
      await supabaseClient.from('ban_appeals').insert({
        player_id: currentUser?.id,
        username: currentUser?.username,
        appeal_reason: reason.trim(),
        status: 'pending'
      });

      document.getElementById('appeal-form').remove();
      
      const success = document.createElement('div');
      success.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#22c55e;color:white;padding:20px 40px;border-radius:12px;z-index:99999;font-weight:bold;';
      success.textContent = '✓ Appeal submitted. We will review it within 24-48 hours.';
      document.body.appendChild(success);
      setTimeout(() => success.remove(), 4000);
    } catch (e) {
      console.error('Appeal error:', e);
      alert('Error submitting appeal. Please try again.');
    }
  },

  // Check if player is banned
  async checkBan(playerId) {
    try {
      const { data, error } = await supabaseClient
        .from('profiles')
        .select('banned_until, ban_reason')
        .eq('id', playerId)
        .single();

      if (error || !data) return { banned: false };

      if (data.banned_until && new Date(data.banned_until) > new Date()) {
        return {
          banned: true,
          until: data.banned_until,
          reason: data.ban_reason
        };
      }
      return { banned: false };
    } catch (e) {
      return { banned: false };
    }
  },

  // Show banned message
  showBannedMessage(banInfo) {
    const until = new Date(banInfo.until);
    const now = new Date();
    const diffMs = until - now;
    const diffMins = Math.ceil(diffMs / (1000 * 60));
    const diffHours = Math.ceil(diffMs / (1000 * 60 * 60));
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    
    // Format remaining time nicely
    let timeRemaining;
    if (diffMins < 60) {
      timeRemaining = `${diffMins} minute${diffMins !== 1 ? 's' : ''}`;
    } else if (diffHours < 24) {
      timeRemaining = `${diffHours} hour${diffHours !== 1 ? 's' : ''}`;
    } else if (diffDays < 365) {
      timeRemaining = `${diffDays} day${diffDays !== 1 ? 's' : ''}`;
    } else {
      timeRemaining = 'Permanent';
    }
    
    const modal = document.createElement('div');
    modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.95);display:flex;align-items:center;justify-content:center;z-index:99999;';
    modal.innerHTML = `
      <div style="background:#1e293b;padding:2rem;border-radius:16px;text-align:center;max-width:500px;border:2px solid #dc2626;">
        <div style="font-size:3rem;">🚫</div>
        <div style="color:#dc2626;font-size:1.5rem;font-weight:bold;margin-top:1rem;">Account Suspended</div>
        <div style="color:#9ca3af;margin-top:1rem;">Your account has been suspended for violating our fair play policy.</div>
        <div style="background:#0f172a;padding:1rem;border-radius:8px;margin-top:1rem;">
          <div style="color:#fbbf24;font-weight:bold;">Reason: ${banInfo.reason || 'Cheating detected'}</div>
          <div style="color:#9ca3af;margin-top:0.5rem;">Ban expires: ${until.toLocaleString()} (${timeRemaining} remaining)</div>
        </div>
        <button onclick="AntiCheat.showAppealForm(); this.closest('div[style*=fixed]').remove();" style="margin-top:1.5rem;background:#6366f1;color:white;border:none;padding:12px 32px;border-radius:8px;cursor:pointer;font-weight:bold;">Submit Appeal</button>
      </div>
    `;
    document.body.appendChild(modal);
    return false; // Player cannot play
  },

  // Clean up session
  endSession(sessionId) {
    delete this.sessions[sessionId];
  }
};

// Make AntiCheat globally accessible
window.AntiCheat = AntiCheat;

// Global function to check ban before starting any game
async function checkBanBeforeGame(gameName) {
  if (!currentUser) return true; // Allow if not logged in (will fail auth later)
  
  const banInfo = await AntiCheat.checkBan(currentUser.id);
  if (banInfo.banned) {
    AntiCheat.showBannedMessage(banInfo);
    return false;
  }
  return true;
}

// ============================================
// PROVABLY FAIR SYSTEM
// ============================================
// Cryptographic fairness verification for all games

const ProvablyFair = {
  // Generate a random seed (32 bytes hex)
  generateSeed: () => {
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    return Array.from(array).map(b => b.toString(16).padStart(2, '0')).join('');
  },

  // Hash a string using SHA-256
  async hash(str) {
    const encoder = new TextEncoder();
    const data = encoder.encode(str);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  },

  // Create a new provably fair game session
  async createGame(gameType, gameId, playerId) {
    const serverSeed = this.generateSeed();
    const serverSeedHash = await this.hash(serverSeed);
    const clientSeed = this.generateSeed().substring(0, 16); // Shorter client seed
    
    // Store in database
    const { data, error } = await supabaseClient
      .from('provably_fair_games')
      .insert({
        game_type: gameType,
        game_id: gameId,
        server_seed: serverSeed,
        server_seed_hash: serverSeedHash,
        client_seed: clientSeed,
        player_id: playerId,
        nonce: 0
      })
      .select()
      .single();
    
    if (error) {
      console.error('Error creating provably fair game:', error);
      return null;
    }
    
    return {
      id: data.id,
      serverSeedHash, // Show this to player BEFORE game
      clientSeed,
      serverSeed // Keep this hidden until game ends
    };
  },

  // Reveal the server seed after game ends
  async revealGame(provablyFairId) {
    const { data, error } = await supabaseClient
      .from('provably_fair_games')
      .update({
        is_revealed: true,
        revealed_at: new Date().toISOString()
      })
      .eq('id', provablyFairId)
      .select()
      .single();
    
    if (error) {
      console.error('Error revealing game:', error);
      return null;
    }
    
    return data;
  },

  // Verify a game outcome
  async verifyGame(serverSeed, serverSeedHash) {
    const calculatedHash = await this.hash(serverSeed);
    return calculatedHash === serverSeedHash;
  },

  // Generate a deterministic result from seeds (for game outcomes)
  async generateResult(serverSeed, clientSeed, nonce, range = 100) {
    const combined = `${serverSeed}:${clientSeed}:${nonce}`;
    const hash = await this.hash(combined);
    // Use first 8 chars of hash as hex number
    const num = parseInt(hash.substring(0, 8), 16);
    return num % range;
  },

  // Get verification data for a game
  async getVerificationData(gameId) {
    const { data, error } = await supabaseClient
      .from('provably_fair_games')
      .select('*')
      .eq('game_id', gameId)
      .single();
    
    if (error) {
      console.error('Error getting verification data:', error);
      return null;
    }
    
    return data;
  }
};

// Provably Fair UI Badge Component
function renderProvablyFairBadge(serverSeedHash, small = false) {
  const size = small ? 'font-size:0.7rem;padding:3px 8px;' : 'font-size:0.8rem;padding:4px 12px;';
  return `
    <div class="provably-fair-badge" style="display:inline-flex;align-items:center;gap:4px;background:linear-gradient(135deg,#059669,#10b981);color:white;border-radius:20px;${size}cursor:pointer;" 
         title="Click to verify fairness">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
        <path d="M9 12l2 2 4-4"/>
      </svg>
      <span>Provably Fair</span>
    </div>
  `;
}

// Show provably fair info modal - make it globally accessible
// gameId = lobby ID, serverSeedHash = hash shown before, serverSeed = revealed after game
window.showProvablyFairInfo = function(serverSeedHash, serverSeed = null, gameId = null) {
  const existing = document.getElementById('provably-fair-modal');
  if (existing) existing.remove();

  const isRevealed = !!serverSeed;

  const modal = document.createElement('div');
  modal.id = 'provably-fair-modal';
  modal.className = 'auth-modal-overlay';
  modal.innerHTML = `
    <div class="auth-modal" style="max-width:520px;">
      <div class="auth-modal-header">
        <div class="auth-modal-title" style="display:flex;align-items:center;gap:8px;">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            <path d="M9 12l2 2 4-4"/>
          </svg>
          Provably Fair ${isRevealed ? '✓ Verified' : ''}
        </div>
        <button class="auth-modal-close" onclick="this.closest('.auth-modal-overlay').remove()">×</button>
      </div>
      
      <div style="padding:1rem;">
        <p style="color:#9ca3af;margin-bottom:1rem;font-size:0.9rem;">
          This game uses cryptographic verification to prove fairness. The outcome was determined 
          <strong>before</strong> the game started and cannot be manipulated.
        </p>
        
        ${gameId ? `
        <div style="background:#1e293b;border-radius:8px;padding:0.75rem;margin-bottom:0.75rem;">
          <div style="font-size:0.75rem;color:#9ca3af;margin-bottom:4px;">Game ID (for lookup)</div>
          <div style="font-family:monospace;font-size:0.75rem;word-break:break-all;color:#fbbf24;">
            ${gameId}
          </div>
        </div>
        ` : ''}
        
        <div style="background:#1e293b;border-radius:8px;padding:0.75rem;margin-bottom:0.75rem;">
          <div style="font-size:0.75rem;color:#9ca3af;margin-bottom:4px;">Server Seed Hash (shown before game)</div>
          <div style="font-family:monospace;font-size:0.75rem;word-break:break-all;color:#10b981;">
            ${serverSeedHash || 'Not available'}
          </div>
        </div>
        
        ${isRevealed ? `
        <div style="background:#1e293b;border-radius:8px;padding:0.75rem;margin-bottom:0.75rem;">
          <div style="font-size:0.75rem;color:#9ca3af;margin-bottom:4px;">Server Seed (revealed after game) ✓</div>
          <div style="font-family:monospace;font-size:0.75rem;word-break:break-all;color:#22c55e;">
            ${serverSeed}
          </div>
        </div>
        
        <div style="background:rgba(34,197,94,0.1);border:1px solid #22c55e;border-radius:8px;padding:0.75rem;margin-bottom:1rem;">
          <div style="color:#22c55e;font-weight:bold;margin-bottom:0.25rem;">✅ Ready to Verify</div>
          <div style="color:#9ca3af;font-size:0.85rem;">
            Copy both values above and paste them in the verification tool to prove this game was fair.
          </div>
        </div>
        ` : `
        <div style="background:rgba(251,191,36,0.1);border:1px solid #fbbf24;border-radius:8px;padding:0.75rem;margin-bottom:1rem;">
          <div style="color:#fbbf24;font-weight:bold;margin-bottom:0.25rem;">⏳ Game In Progress</div>
          <div style="color:#9ca3af;font-size:0.85rem;">
            The server seed will be revealed after the game ends. You can then verify the outcome was fair.
          </div>
        </div>
        `}
        
        <div style="font-size:0.85rem;color:#9ca3af;">
          <strong style="color:white;">How it works:</strong>
          <ol style="margin-top:0.5rem;padding-left:1.2rem;">
            <li>Before the game, we generate a secret seed and show you its hash</li>
            <li>After the game, we reveal the actual seed</li>
            <li>You can verify: hash(seed) = the hash we showed you</li>
            <li>This proves we couldn't have changed the outcome</li>
          </ol>
        </div>
        
        <div style="margin-top:1rem;text-align:center;">
          <a href="verify.html" target="_blank" class="btn btn-secondary" style="font-size:0.85rem;">
            Open Verification Tool →
          </a>
        </div>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });
}

function openDepositModal() {
  if (!supabaseClient) return;

  const existing = document.getElementById("deposit-modal-overlay");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "deposit-modal-overlay";
  overlay.className = "auth-modal-overlay";
  overlay.innerHTML = `
    <div class="auth-modal">
      <div class="auth-modal-header">
        <div class="auth-modal-title">Add cash</div>
        <button class="auth-modal-close" id="deposit-modal-close">×</button>
      </div>
      <form id="deposit-form" class="auth-forms auth-forms-vertical">
        <label class="auth-field">
          <span class="auth-label">Amount (USD)</span>
          <input name="amount" type="number" min="1" step="1" placeholder="1" required />
        </label>
        <div class="small-text" style="margin-top:0.4rem;margin-bottom:0.4rem;">
          Card deposits are paused while the regulated skill-gaming processor is being integrated. Bitcoin checkout is available.
        </div>
        <button class="btn" type="submit" id="deposit-submit" style="width:100%;margin-top:0.2rem;">Continue with Bitcoin</button>
      </form>
      <div id="deposit-error" class="error" style="margin-top:0.4rem;min-height:1.1em;"></div>
      <div class="small-text" style="margin-top:0.3rem;color:#9ca3af;">
        Minimum deposit is $1. Amounts must be whole dollars.
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const close = () => overlay.remove();

  const closeBtn = document.getElementById("deposit-modal-close");
  if (closeBtn) closeBtn.addEventListener("click", close);

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  const form = document.getElementById("deposit-form");
  const errorEl = document.getElementById("deposit-error");
  const submitBtn = document.getElementById("deposit-submit");

  if (form && submitBtn) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!supabaseClient) return;

      const amountInput = /** @type {HTMLInputElement} */ (form.querySelector('input[name="amount"]'));
      const raw = amountInput && amountInput.value ? amountInput.value.trim() : "";
      const amount = Number(raw);

      if (!errorEl) return;
      errorEl.textContent = "";

      if (!Number.isFinite(amount) || amount < 1 || !Number.isInteger(amount)) {
        errorEl.textContent = "Enter a whole-dollar amount of at least $1.";
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Creating checkout...";

      startBitcoinDeposit(amount)
        .then((ok) => {
          if (!ok) {
            errorEl.textContent = "Could not create Bitcoin checkout. Please try again.";
            return;
          }
          close();
        })
        .catch((err) => {
          console.error("Failed to start Bitcoin deposit", err);
          if (errorEl) errorEl.textContent = "Failed to start deposit. Please try again.";
        })
        .finally(() => {
          submitBtn.disabled = false;
          submitBtn.textContent = "Continue with Bitcoin";
        });
    });
  }
}

function openAuthModal(mode) {
  if (!authModalRoot) return;
  const modalMode = mode === "signup" ? "signup" : "login";

  if (modalMode === "login") {
    authModalRoot.innerHTML = `
      <div class="auth-modal-overlay" id="auth-modal-overlay">
        <div class="auth-modal">
          <div class="auth-modal-header">
            <div class="auth-modal-title">Sign In</div>
            <button class="auth-modal-close" id="auth-modal-close">×</button>
          </div>
          <form id="login-form" class="auth-forms auth-forms-vertical">
            <label class="auth-field">
              <span class="auth-label">Email / Username</span>
              <input name="email" type="text" placeholder="you@example.com or your username" required />
            </label>
            <label class="auth-field">
              <span class="auth-label">Password</span>
              <input name="password" type="password" placeholder="••••••••" required />
            </label>
            <button
              type="button"
              id="forgot-password-btn"
              class="link-btn"
              style="margin-top:0.2rem;"
            >
              Forgot Password?
            </button>
            <button class="btn" type="submit" style="width:100%;margin-top:0.6rem;">Sign In</button>
          </form>
          <div id="auth-error" class="error"></div>
          <div class="auth-modal-footer">
            Don’t have an account?
            <button type="button" id="auth-modal-switch-to-signup" class="link-btn" style="margin-left:0.15rem;">
              Register an Account
            </button>
          </div>
        </div>
      </div>
    `;

    const overlay = document.getElementById("auth-modal-overlay");
    const closeBtn = document.getElementById("auth-modal-close");
    const loginForm = document.getElementById("login-form");
    const forgotBtn = document.getElementById("forgot-password-btn");
    const switchToSignup = document.getElementById("auth-modal-switch-to-signup");

    if (overlay) {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closeAuthModal();
      });
    }
    if (closeBtn) {
      closeBtn.addEventListener("click", () => closeAuthModal());
    }
    if (loginForm) {
      loginForm.addEventListener("submit", handleLogin);
    }
    if (forgotBtn && loginForm) {
      forgotBtn.addEventListener("click", async () => {
        if (!supabaseClient) return;
        const errorEl = document.getElementById("auth-error");
        if (!errorEl) return;

        const emailInput = loginForm.querySelector('input[name="email"]');
        const email = emailInput && emailInput.value ? emailInput.value.trim() : "";

        if (!email) {
          errorEl.textContent = "Enter your email above first, then click Forgot Password.";
          return;
        }

        try {
          errorEl.textContent = "";
          const { error } = await supabaseClient.auth.resetPasswordForEmail(email);
          if (error) throw error;
          errorEl.textContent = "If that email exists, a reset link has been sent.";
        } catch (err) {
          console.error(err);
          errorEl.textContent = err.message || "Failed to start password reset.";
        }
      });
    }
    if (switchToSignup) {
      switchToSignup.addEventListener("click", () => {
        openAuthModal("signup");
      });
    }
  } else {
    authModalRoot.innerHTML = `
      <div class="auth-modal-overlay" id="auth-modal-overlay">
        <div class="auth-modal">
          <div class="auth-modal-header">
            <div class="auth-modal-title">Create an Account</div>
            <button class="auth-modal-close" id="auth-modal-close">×</button>
          </div>
          <form id="signup-form" class="auth-forms auth-forms-vertical">
            <label class="auth-field">
              <span class="auth-label">Email</span>
              <input name="email" type="email" placeholder="you@example.com" required />
            </label>
            <label class="auth-field">
              <span class="auth-label">Username</span>
              <input name="username" type="text" placeholder="Pick something unique" required />
            </label>
            <label class="auth-field">
              <span class="auth-label">Password</span>
              <input name="password" type="password" placeholder="••••••••" required />
            </label>
            <button class="btn" type="submit" style="width:100%;margin-top:0.6rem;">Register</button>
          </form>
          <div id="auth-error" class="error"></div>
          <div class="auth-modal-footer">
            Already have an account?
            <button type="button" id="auth-modal-switch-to-login" class="link-btn" style="margin-left:0.15rem;">
              Sign in
            </button>
          </div>
        </div>
      </div>
    `;

    const overlay = document.getElementById("auth-modal-overlay");
    const closeBtn = document.getElementById("auth-modal-close");
    const signupForm = document.getElementById("signup-form");
    const switchToLogin = document.getElementById("auth-modal-switch-to-login");

    if (overlay) {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closeAuthModal();
      });
    }
    if (closeBtn) {
      closeBtn.addEventListener("click", () => closeAuthModal());
    }
    if (signupForm) {
      signupForm.addEventListener("submit", handleSignup);
    }
    if (switchToLogin) {
      switchToLogin.addEventListener("click", () => {
        openAuthModal("login");
      });
    }
  }
}

function closeAuthModal() {
  if (authModalRoot) {
    authModalRoot.innerHTML = "";
  }
}

// --- State ---
let currentUser = null;
let currentView = "hub"; // "hub" | "game"
let currentGameId = null;
let currentAuthMode = "login"; // "login" | "signup"
let operatorMatchesFilter = "all"; // kept for potential future use
let wagersFilter = "all"; // "all" | "wins" | "losses" | "today"

// --- Mobile / fullscreen helpers ---
function isTouchDevice() {
  return (
    typeof window !== "undefined" &&
    ("ontouchstart" in window || navigator.maxTouchPoints > 0)
  );
}

/**
 * Request fullscreen for the active game shell.
 * Falls back to a fake-fullscreen class on browsers that block or don't
 * support the Fullscreen API (notably iOS Safari).
 */
async function enterGameFullscreen() {
  const shell = document.getElementById("game-shell");
  if (!shell) return;

  shell.classList.add("game-shell--fake-fullscreen");

  const target = document.fullscreenEnabled ? shell : document.documentElement;
  if (target.requestFullscreen) {
    try {
      await target.requestFullscreen();
      return;
    } catch (err) {
      console.warn("requestFullscreen failed, using fake fullscreen", err);
    }
  }

  // iOS Safari fallback: lock scroll and fix the shell to the viewport.
  document.body.classList.add("game-shell--no-scroll");
  window.scrollTo(0, 0);
  updateFullscreenUI();
}

function exitGameFullscreen() {
  const shell = document.getElementById("game-shell");
  if (shell) shell.classList.remove("game-shell--fake-fullscreen");
  document.body.classList.remove("game-shell--no-scroll");

  if (document.exitFullscreen && document.fullscreenElement) {
    document.exitFullscreen().catch((err) => console.error(err));
  }
  updateFullscreenUI();
}

function toggleGameFullscreen() {
  const shell = document.getElementById("game-shell");
  const isFullscreen = document.fullscreenElement || (shell && shell.classList.contains("game-shell--fake-fullscreen"));
  if (isFullscreen) {
    exitGameFullscreen();
  } else {
    enterGameFullscreen().catch((err) => console.error(err));
  }
}

// Free Spin Wheel (replaces the old daily coin bonus).
// NOTE: reuses the existing `last_daily_at` profiles column to track the last
// spin claim time so no database migration is required. Cash winnings are
// paid directly into cash_balance the instant a spin resolves.
const SPIN_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours between free spins
// Ordered highest-amount/lowest-count first so the even-distribution
// placement algorithm spreads rare, valuable slices around the wheel first.
const SPIN_WHEEL_PRIZE_GROUPS = [
  { amount: 0.50, count: 1, color: "#facc15", textColor: "#3a2400", label: "50¢", jackpot: true },
  { amount: 0.40, count: 2, color: "#fb923c", textColor: "#3a1600", label: "40¢" },
  { amount: 0.30, count: 3, color: "#34d399", textColor: "#022c22", label: "30¢" },
  { amount: 0.25, count: 4, color: "#818cf8", textColor: "#1e1b4b", label: "25¢" },
  { amount: 0.10, count: 5, color: "#38bdf8", textColor: "#082f49", label: "10¢" },
  { amount: 0.05, count: 10, color: "#94a3b8", textColor: "#1e293b", label: "5¢" },
];
let spinWheelRotation = 0; // cumulative rotation (deg), persists across modal opens
let spinInProgress = false;

const WAGER_AMOUNTS = [50, 100, 500, 1000];
let currentWagerIndex = 1; // start at 100 coins
const WAGER_COOLDOWN_MS = 10_000; // 10 seconds between wagers per game
const lastWagerAtByGame = {}; // { [gameId]: timestamp }
const MATCH_TIMEOUT_MS = 10 * 60 * 1000; // Each occupied seat gets 10 minutes from its own entry time.
const RAINLINE_MATCH_TIMEOUT_MS = 5 * 60 * 1000;

function matchPlayerStartedAt(match, slot) {
  return match?.[`${slot}_started_at`] || match?.created_at || null;
}

function matchDeadlinesExpired(match) {
  if (!match) return false;
  return ['player1', 'player2', 'player3'].every((slot) => {
    if (!match[`${slot}_id`]) return true;
    const startedAt = matchPlayerStartedAt(match, slot);
    return !startedAt || new Date(startedAt).getTime() + MATCH_TIMEOUT_MS <= Date.now();
  });
}

// Cash tournament entry amounts (real money)
const CASH_ENTRY_AMOUNTS = [0.5, 1, 2, 5, 10, 20];
let currentCashEntryIndex = 1; // start at $1

const ADMIN_USERNAMES = ["zoominz9"]; // usernames allowed to see admin-only views

function getCurrentWagerAmount() {
  return WAGER_AMOUNTS[currentWagerIndex] || WAGER_AMOUNTS[0];
}

function cycleWagerAmount() {
  currentWagerIndex = (currentWagerIndex + 1) % WAGER_AMOUNTS.length;
  updateWagerButtons();
}

function setWagerIndex(nextIndex) {
  const clamped = Math.max(0, Math.min(WAGER_AMOUNTS.length - 1, nextIndex));
  currentWagerIndex = clamped;
  updateWagerButtons();
}

function increaseWagerAmount() {
  setWagerIndex(currentWagerIndex + 1);
}

function decreaseWagerAmount() {
  setWagerIndex(currentWagerIndex - 1);
}

// Cash entry helpers
function getCurrentCashEntry() {
  return CASH_ENTRY_AMOUNTS[currentCashEntryIndex] || CASH_ENTRY_AMOUNTS[0];
}

function setCashEntryIndex(nextIndex) {
  const clamped = Math.max(0, Math.min(CASH_ENTRY_AMOUNTS.length - 1, nextIndex));
  currentCashEntryIndex = clamped;
  updateFlappyCashUI();
  if (typeof updateGermsCashUI === "function") updateGermsCashUI();
  if (typeof updateNightShiftCashUI === "function") updateNightShiftCashUI();
  if (typeof updateGeometryRushCashUI === "function") updateGeometryRushCashUI();
  if (typeof updateColorRushCashUI === "function") updateColorRushCashUI();
  if (typeof updateSpeedMinesweeperCashUI === "function") updateSpeedMinesweeperCashUI();
  if (typeof updateProGolfCashUI === "function") updateProGolfCashUI();
  if (typeof updatePrimeShotCashUI === "function") updatePrimeShotCashUI();
  if (typeof updateMidnightBowlingCashUI === "function") updateMidnightBowlingCashUI();
  if (typeof updateVelocityRunCashUI === "function") updateVelocityRunCashUI();
  if (typeof updateRainlineCashUI === "function") updateRainlineCashUI();
  if (typeof updateKillTheBirdCashUI === "function") updateKillTheBirdCashUI();
  if (typeof updatePaperGlideCashUI === "function") updatePaperGlideCashUI();
}

function increaseCashEntry() {
  setCashEntryIndex(currentCashEntryIndex + 1);
}

function decreaseCashEntry() {
  setCashEntryIndex(currentCashEntryIndex - 1);
}

function updateWagerButtons() {
  const amount = getCurrentWagerAmount();

  const total = amount * 2;
  const fee = Math.round(total * 0.15);
  const payout = total - fee;

  const germsBtn = document.getElementById("germs-wager");
  if (germsBtn) {
    germsBtn.textContent = "Start Match";
  }
  const germsBetLabel = document.getElementById("germs-bet-label");
  if (germsBetLabel) {
    germsBetLabel.textContent = `Entry fee: ${amount}`;
  }
  const germsPayout = document.getElementById("germs-payout");
  if (germsPayout) {
    germsPayout.textContent = `Win - ${payout}`;
  }
  const germsUp = document.getElementById("germs-bet-up");
  const germsDown = document.getElementById("germs-bet-down");
  if (germsUp) germsUp.disabled = currentWagerIndex >= WAGER_AMOUNTS.length - 1;
  if (germsDown) germsDown.disabled = currentWagerIndex <= 0;
}

function updateGermsCashUI() {
  const entry = getCurrentCashEntry();
  const total = entry * 2;
  const fee = total * 0.15;
  const payout = total - fee;

  const cashLabel = document.getElementById("germs-cash-label");
  if (cashLabel) {
    cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  }
  const cashPayout = document.getElementById("germs-cash-payout");
  if (cashPayout) {
    cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  }
  const cashUp = document.getElementById("germs-cash-up");
  const cashDown = document.getElementById("germs-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

function setGermsWagerMode(mode) {
  germsWagerMode = mode;
  const coinControls = document.getElementById("germs-coin-controls");
  const cashControls = document.getElementById("germs-cash-controls");
  const coinToggle = document.getElementById("germs-mode-coin");
  const cashToggle = document.getElementById("germs-mode-cash");

  if (mode === "cash") {
    if (coinControls) coinControls.style.display = "none";
    if (cashControls) cashControls.style.display = "";
    if (coinToggle) coinToggle.classList.remove("active");
    if (cashToggle) cashToggle.classList.add("active");
    updateGermsCashUI();
  } else {
    if (coinControls) coinControls.style.display = "";
    if (cashControls) cashControls.style.display = "none";
    if (coinToggle) coinToggle.classList.add("active");
    if (cashToggle) cashToggle.classList.remove("active");
    updateWagerButtons();
  }
}

function isAdmin() {
  return !!(
    currentUser &&
    currentUser.username &&
    ADMIN_USERNAMES.includes(currentUser.username)
  );
}

// When a user joins an existing Flappy wager from history, we stash
// the match to attach wager state after Flappy mounts.
let pendingFlappyJoin = null; // { matchId, slot }
// Same pattern for Avoid the Germs wagers.
let pendingGermsJoin = null; // { matchId, slot, isCashMode, cashEntry }

// --- DOM refs ---
const authSection = document.getElementById("auth-section");
const mainContent = document.getElementById("main-content");
const authModalRoot = document.getElementById("auth-modal-root");

function render() {
  stopResultsWatch();
  document.body.classList.toggle('game-view', currentView === 'game');
  document.body.classList.toggle('results-view', currentView === 'hub' && hubPanel === 'results');
  document.body.classList.remove('immersive-play');
  renderAuth();
  renderMain();
  renderNavigationShell();
}

function renderNavigationShell() {
  document.body.classList.toggle('account-view', currentView === 'profile');
  document.body.classList.toggle('rewards-view', currentView === 'rewards');
  document.querySelectorAll('.mobile-bottom-nav').forEach(nav => nav.remove());
  if (currentUser) {
    authSection.innerHTML = `<div class="wallet-chip"><span id="cash-balance-header">$${Number(currentUser.cash_balance ?? 0).toFixed(2)}</span><button id="header-deposit-btn" aria-label="Deposit money">+</button></div>`;
    document.getElementById('header-deposit-btn').addEventListener('click', openDepositModal);
  }
  if (currentView === 'game') return;
  const active = currentView === 'profile' ? 'account' : currentView === 'rewards' ? 'rewards' : hubPanel === 'results' ? 'results' : 'games';
  const icons = {
    results: '<path d="M6 3h12v18H6zM9 7h6M9 11h6M9 15h4"/>',
    games: '<path d="M7 7h10c3 0 5 10 3 11-2 2-4-2-5-2H9c-1 0-3 4-5 2C2 17 4 7 7 7zM8 10v4M6 12h4M16 11h.01M18 13h.01"/>',
    rewards: '<path d="M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8C3 8 6-1 12 8c6-9 9 0 0 0z"/>',
    account: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>'
  };
  const nav = document.createElement('nav');
  nav.className = 'hub-navigation mobile-bottom-nav';
  nav.setAttribute('aria-label', 'Primary navigation');
  nav.innerHTML = [['results', 'Results'], ['games', 'Play'], ['rewards', 'Rewards'], ['account', 'Account']].map(([key, label]) => `<button class="mobile-nav-item ${active === key ? 'active' : ''}" data-tab="${key}" ${active === key ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">${icons[key]}</svg><span>${label}</span></button>`).join('');
  mainContent.append(nav);
  nav.addEventListener('click', event => {
    const tab = event.target.closest('[data-tab]')?.dataset.tab;
    if (!tab) return;
    if (tab === 'account' && !currentUser) { openAuthModal('login'); return; }
    currentView = tab === 'account' ? 'profile' : tab === 'rewards' ? 'rewards' : 'hub';
    if (currentView === 'hub') hubPanel = tab;
    render();
    window.scrollTo(0, 0);
  });
}

function renderRewardsScreen() {
  const spin = currentUser ? getSpinInfo(currentUser) : null;
  mainContent.innerHTML = `<div class="rewards-page"><header class="page-heading"><span class="page-eyebrow">A little extra</span><h1>Rewards</h1><p>Make more of every visit.</p></header><section class="reward-feature card"><div class="reward-emblem" aria-hidden="true">✦</div><span class="page-eyebrow">Daily reward</span><h2>Your daily spin</h2><p>Spin the wheel for a chance to win up to <strong>$0.50</strong>.</p><div class="reward-availability">${spin ? spin.ready ? 'Your free spin is ready' : `Next spin in ${spin.formattedRemaining}` : 'Sign in to claim your free spin'}</div><button id="rewards-spin-btn" class="btn" ${spin && !spin.ready ? 'disabled' : ''}>${spin ? 'Spin the wheel' : 'Sign in to spin'}</button></section></div>`;
  document.getElementById('rewards-spin-btn').addEventListener('click', () => currentUser ? openSpinWheelModal() : openAuthModal('login'));
}

// Update just the balance display without full re-render
function updateBalanceDisplay() {
  if (!currentUser) return;
  
  console.log('[UI] Updating balance display - cash:', currentUser.cash_balance);
  
  // Update header cash balance by ID  
  const cashBalanceHeaderEl = document.getElementById('cash-balance-header');
  if (cashBalanceHeaderEl) {
    cashBalanceHeaderEl.textContent = `$${(currentUser.cash_balance || 0).toFixed(2)}`;
  }
  
  // Update profile cash balance if visible
  const cashBalanceEl = document.getElementById('cash-balance');
  if (cashBalanceEl) {
    cashBalanceEl.textContent = `${(currentUser.cash_balance || 0).toFixed(2)}`;
  }
  
  // Update dash cash balance display if visible
  const dashCashBalance = document.getElementById('dash-cash-balance');
  if (dashCashBalance) {
    dashCashBalance.textContent = `Balance: $${(currentUser.cash_balance || 0).toFixed(2)}`;
  }
}

function renderAuth() {
  if (!supabaseClient) {
    authSection.innerHTML = ``;
    return;
  }

  if (!currentUser) {
    authSection.innerHTML = `
      <div class="header-auth-buttons">
        <button id="header-login-btn" class="btn btn-secondary">Login</button>
        <button id="header-register-btn" class="btn">Register</button>
      </div>
    `;

    const loginBtn = document.getElementById("header-login-btn");
    const registerBtn = document.getElementById("header-register-btn");
    if (loginBtn) {
      loginBtn.addEventListener("click", () => {
        openAuthModal("login");
      });
    }
    if (registerBtn) {
      registerBtn.addEventListener("click", () => {
        openAuthModal("signup");
      });
    }
  } else {
    const spinInfo = getSpinInfo(currentUser);

    authSection.innerHTML = `
      <div class="card auth-logged-in">
        <div class="auth-user-row">
          <div class="auth-user-meta" style="display:flex;align-items:center;gap:0.5rem;">
            <div class="auth-username">@${currentUser.username}</div>
            ${
              isAdmin()
                ? `<a href="admin.html" class="btn btn-secondary" style="padding:0.15rem 0.6rem;font-size:0.7rem;text-decoration:none;background:#dc2626;">🛡️ Admin Panel</a>`
                : ""
            }
          </div>
          <div class="balance-display">
            <div class="balance-amount">
              <span id="cash-balance-header">$${Number(currentUser.cash_balance ?? 0).toFixed(2)}</span>
              <button id="header-deposit-btn" class="btn btn-secondary" style="margin-left:0.4rem;padding:0.1rem 0.55rem;font-size:0.7rem;line-height:1;">Deposit</button>
              <button id="balance-refresh-btn" class="btn btn-secondary" style="margin-left:0.35rem;padding:0.1rem 0.4rem;font-size:0.7rem;line-height:1;">↻</button>
            </div>
          </div>
        </div>

        <div
          id="spin-banner"
          class="small-text"
          style="margin-top:0.6rem;margin-bottom:0.4rem;padding:0.4rem 0.6rem;border-radius:999px;background:linear-gradient(90deg, rgba(250,204,21,0.12), rgba(251,146,60,0.12));border:1px solid rgba(250,204,21,0.4);display:flex;flex-wrap:wrap;gap:0.6rem;align-items:center;justify-content:space-between;"
        >
          <div style="display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center;">
            <span style="font-weight:600;">🎡 Free spin: win up to $0.50</span>
            <span style="opacity:0.9;">
              ${spinInfo.ready ? "Ready to spin now" : `Next spin in ${spinInfo.formattedRemaining}`}
            </span>
          </div>
          <button
            id="spin-wheel-btn"
            class="btn btn-secondary"
            ${spinInfo.ready ? "" : "disabled"}
            style="padding:0.25rem 0.75rem;font-size:0.75rem;white-space:nowrap;"
          >
            Spin the wheel
          </button>
        </div>
        <div class="auth-actions-row">
          <button id="logout-btn" class="btn btn-secondary" style="margin-left:auto;">Log out</button>
        </div>
      </div>
    `;

    const balanceRefreshBtn = document.getElementById("balance-refresh-btn");
    if (balanceRefreshBtn) {
      balanceRefreshBtn.addEventListener("click", () => {
        if (!supabaseClient || !currentUser) return;
        loadCurrentUser().catch((err) => console.error("Failed to refresh balance", err));
      });
    }

    const headerDepositBtn = document.getElementById("header-deposit-btn");
    if (headerDepositBtn) {
      headerDepositBtn.addEventListener("click", () => {
        openDepositModal();
      });
    }

    document.getElementById("logout-btn").addEventListener("click", handleLogout);
    const spinWheelBtn = document.getElementById("spin-wheel-btn");
    if (spinWheelBtn) {
      spinWheelBtn.addEventListener("click", openSpinWheelModal);
    }

    const balancePill = authSection.querySelector(".balance-amount");
    if (balancePill) {
      balancePill.classList.remove("flash");
      // Force reflow so the animation can restart if it was already applied previously.
      // eslint-disable-next-line no void
      void balancePill.offsetWidth;
      balancePill.classList.add("flash");
    }
  }
}

function renderMain() {
  if (currentView === "hub") {
    renderHub();
  } else if (currentView === "game") {
    renderGameScreen();
  } else if (currentView === "profile") {
    renderProfileScreen();
  } else if (currentView === "rewards") {
    renderRewardsScreen();
  }
}

function renderProfileScreen() {
  if (!currentUser) {
    currentView = "hub";
    render();
    openAuthModal("login");
    return;
  }

  mainContent.innerHTML = `
    <section class="card" style="margin-bottom:1rem;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
        <div>
          <span class="page-eyebrow">Your space</span>
          <h2 class="section-title">Account</h2>
          <p class="small-text">@${currentUser.username}</p>
          ${isAdmin() ? '<a href="admin.html" class="account-admin-link">Open admin panel</a>' : ''}
        </div>
        <button id="profile-logout" class="btn btn-secondary">Log out</button>
      </div>
    </section>

    <section class="card" style="margin-bottom:1rem;">
      <h3 class="section-title">Account info</h3>
      <div class="small-text" style="margin-top:0.5rem;">
        <strong>Username:</strong> @${currentUser.username}
      </div>
      <div class="small-text" style="margin-top:0.25rem;">
        <strong>Email:</strong> ${currentUser.email || "(not set)"}
      </div>
      <div class="small-text" style="margin-top:0.25rem;">
        <strong>Cash balance:</strong> $<span id="cash-balance">${Number(currentUser.cash_balance ?? 0).toFixed(2)}</span>
        <button id="cash-deposit-btn" class="btn btn-secondary" style="margin-left:0.5rem;padding:0.15rem 0.5rem;font-size:0.75rem;">Deposit</button>
        <button id="account-balance-refresh" class="btn btn-secondary" style="margin-left:0.5rem;padding:0.15rem 0.5rem;font-size:0.75rem;">Refresh</button>
      </div>
      <div class="small-text" style="margin-top:0.25rem;">
        <strong>KYC status:</strong> ${currentUser.kyc_status || "unverified"}
      </div>

    </section>

    <section class="card" style="margin-bottom:0.75rem;">
      <div style="display:flex;flex-wrap:wrap;gap:1.25rem;align-items:flex-start;">
        <div style="flex:1 1 260px;min-width:0;padding-right:0.75rem;border-right:1px solid rgba(148,163,184,0.22);">
          <div class="small-text" style="text-transform:uppercase;letter-spacing:0.08em;font-size:0.7rem;color:#9ca3af;margin-bottom:0.15rem;">Email</div>
          <h3 class="section-title" style="margin-bottom:0.1rem;">Change email</h3>
          <form id="change-email-form" class="auth-forms auth-forms-vertical" style="margin-top:0.3rem;">
            <label class="auth-field">
              <span class="auth-label">Current password</span>
              <input name="current_password" type="password" placeholder="••••••••" required />
            </label>
            <label class="auth-field">
              <span class="auth-label">New email</span>
              <input name="new_email" type="email" placeholder="you@example.com" required />
            </label>
            <button class="btn" type="submit" style="margin-top:0.4rem;">Update email</button>
          </form>
          <div id="change-email-status" class="small-text" style="margin-top:0.35rem; min-height:1em;"></div>
        </div>

        <div style="flex:1 1 260px;min-width:0;padding-left:0.75rem;">
          <div class="small-text" style="text-transform:uppercase;letter-spacing:0.08em;font-size:0.7rem;color:#9ca3af;margin-bottom:0.15rem;">Password</div>
          <h3 class="section-title" style="margin-bottom:0.1rem;">Change password</h3>
          <form id="change-password-form" class="auth-forms auth-forms-vertical" style="margin-top:0.3rem;">
            <label class="auth-field">
              <span class="auth-label">Current password</span>
              <input name="current_password" type="password" placeholder="••••••••" required />
            </label>
            <label class="auth-field">
              <span class="auth-label">New password</span>
              <input name="new_password" type="password" placeholder="••••••••" required />
            </label>
            <label class="auth-field">
              <span class="auth-label">Confirm new password</span>
              <input name="confirm_password" type="password" placeholder="••••••••" required />
            </label>
            <button class="btn" type="submit" style="margin-top:0.4rem;">Update password</button>
          </form>
          <div id="change-password-status" class="small-text" style="margin-top:0.35rem; min-height:1em;"></div>
        </div>
      </div>
    </section>

    <section class="card" style="margin-bottom:1rem;">
      <h3 class="section-title">Cash activity</h3>
      <p class="small-text" style="margin-top:0.5rem;">Recent deposits and withdrawals for this account.</p>
      <div id="cash-activity" class="small-text" style="margin-top:0.5rem; min-height:1.5em;">Loading recent activity...</div>
    </section>

    <section class="card" style="margin-bottom:1rem;">
      <h3 class="section-title">Withdraw Cash to Bitcoin</h3>
      <p class="small-text" style="margin-top:0.5rem;">Minimum withdrawal is $5. Cashouts require KYC approval and pay a Lightning Network invoice from your wallet.</p>
      <form id="cash-withdrawal-form" class="auth-forms auth-forms-vertical" style="margin-top:0.35rem;max-width:320px;">
        <label class="auth-field">
          <span class="auth-label">Amount (Cash)</span>
          <input name="amount_cash" type="number" min="5" step="0.01" placeholder="5.00" required />
        </label>
        <label class="auth-field">
          <span class="auth-label">Lightning invoice (BOLT11)</span>
          <input name="lightning_invoice" type="text" placeholder="lnbc1..." required />
        </label>
        <button id="cash-withdraw-btn" class="btn" type="submit" style="margin-top:0.4rem;">Withdraw to Bitcoin</button>
      </form>
      <div id="cash-withdrawal-status" class="small-text" style="margin-top:0.35rem; min-height:1em;"></div>
      <div id="cash-deposit-status" class="small-text" style="margin-top:0.25rem; min-height:1em;"></div>
    </section>

    <section class="card">
      <h3 class="section-title">Wager activity</h3>
      <p class="small-text" style="margin-top:0.5rem;">Your scores, payouts and tournament history are available in the Results tab.</p>
    </section>
  `;

  document.getElementById('profile-logout')?.addEventListener('click', handleLogout);
  document.getElementById('account-balance-refresh')?.addEventListener('click', () => {
    loadCurrentUser().catch(err => console.error('Failed to refresh balance', err));
  });

  const changeEmailForm = document.getElementById("change-email-form");
  if (changeEmailForm) {
    changeEmailForm.addEventListener("submit", handleChangeEmailSubmit);
  }

  const changePasswordForm = document.getElementById("change-password-form");
  if (changePasswordForm) {
    changePasswordForm.addEventListener("submit", handleChangePasswordSubmit);
  }

  const cashDepositBtn = document.getElementById("cash-deposit-btn");
  if (cashDepositBtn) {
    cashDepositBtn.addEventListener("click", () => {
      openDepositModal();
    });
  }

  const withdrawForm = document.getElementById("cash-withdrawal-form");
  if (withdrawForm) {
    withdrawForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const statusEl = document.getElementById("cash-withdrawal-status");
      const withdrawBtn = document.getElementById("cash-withdraw-btn");
      if (statusEl) statusEl.textContent = "Submitting withdrawal...";
      if (withdrawBtn) withdrawBtn.disabled = true;

      const form = event.target;
      const amountInput = form.amount_cash;
      const invoiceInput = form.lightning_invoice;
      const amountCash = Number(amountInput.value);
      const lightningInvoice = invoiceInput.value.trim();

      startBitcoinWithdrawal(amountCash, lightningInvoice)
        .then((ok) => {
          if (!statusEl) return;
          if (ok) {
            statusEl.textContent = "Withdrawal requested. Your Cash balance has been updated.";
            form.reset();
          } else {
            statusEl.textContent = "Withdrawal failed. Check amount, address, and KYC status.";
          }
        })
        .catch((err) => {
          console.error("Failed to request withdrawal", err);
          if (statusEl) statusEl.textContent = "Withdrawal failed. Please try again.";
        })
        .finally(() => {
          if (withdrawBtn) withdrawBtn.disabled = false;
        });
    });
  }

  const activityEl = document.getElementById("cash-activity");
  if (activityEl && supabaseClient && currentUser) {
    loadCashActivity().catch((err) => {
      console.error("Failed to load cash activity", err);
      activityEl.textContent = "Could not load recent activity.";
    });
  }
}

async function startBitcoinDeposit(amountCash = 5) {
  if (!supabaseClient) return false;

  const {
    data: { session },
    error: sessionError,
  } = await supabaseClient.auth.getSession();

  if (sessionError || !session || !session.access_token) {
    console.error("No auth session found for deposit", sessionError);
    return false;
  }

  try {
    const res = await fetch(
      "https://chyhilxjcjjzeragkkoq.functions.supabase.co/create-btc-checkout",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ amountCash }),
      }
    );

    if (!res.ok) {
      console.error("create-btc-checkout failed", res.status, await res.text());
      return false;
    }

    const { hostedUrl } = await res.json();

    if (!hostedUrl) {
      return false;
    }

    window.open(hostedUrl, "_blank", "noopener,noreferrer");
    return true;
  } catch (err) {
    console.error("Error calling create-btc-checkout", err);
    return false;
  }
}

async function startBitcoinWithdrawal(amountCash, lightningInvoice) {
  if (!supabaseClient) return false;
  const { error } = await supabaseClient.rpc('rpc_request_withdrawal', {
    p_amount: amountCash,
    p_lightning_invoice: lightningInvoice,
  });
  if (error) {
    console.error('Withdrawal request failed', error);
    return false;
  }
  await loadCurrentUser();
  return true;
}

async function loadCashActivity() {
  if (!supabaseClient || !currentUser) return;
  const activityEl = document.getElementById("cash-activity");
  if (!activityEl) return;

  const [{ data: deposits, error: depError }, { data: withdrawals, error: wdError }] = await Promise.all([
    supabaseClient
      .from("deposits")
      .select("id, cash_amount, created_at, status")
      .eq("user_id", currentUser.id)
      .order("created_at", { ascending: false })
      .limit(5),
    supabaseClient
      .from("withdrawals")
      .select("id, amount_cash, created_at, status")
      .eq("user_id", currentUser.id)
      .order("created_at", { ascending: false })
      .limit(5),
  ]);

  if (depError || wdError) {
    console.error("Error loading cash activity", depError, wdError);
    activityEl.textContent = "Could not load recent activity.";
    return;
  }

  const depositEvents = (deposits || []).map((d) => ({
    amount: Number(d.cash_amount ?? 0),
    created_at: d.created_at,
    status: d.status,
  }));

  const withdrawalEvents = (withdrawals || []).map((w) => ({
    amount: Number(w.amount_cash ?? 0),
    created_at: w.created_at,
    status: w.status,
  }));

  if (!depositEvents.length && !withdrawalEvents.length) {
    activityEl.textContent = "No cash deposits or withdrawals yet.";
    return;
  }

  const formatList = (items, label) => {
    if (!items.length) {
      return `<div class="small-text" style="margin-bottom:0.25rem;">No ${label.toLowerCase()} yet.</div>`;
    }
    const sorted = [...items].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    const top = sorted.slice(0, 5);
    return top
      .map((e) => {
        const date = new Date(e.created_at);
        const formattedDate = isNaN(date.getTime()) ? "" : date.toLocaleString();
        return `<div style="margin-bottom:0.25rem;">${label} $${e.amount.toFixed(2)} – ${
          e.status || "pending"
        }${formattedDate ? ` · ${formattedDate}` : ""}</div>`;
      })
      .join("");
  };

  activityEl.innerHTML = `
    <div style="margin-bottom:0.35rem;"><strong>Deposits</strong></div>
    ${formatList(depositEvents, "Deposit")}
    <div style="margin-top:0.5rem;margin-bottom:0.35rem;"><strong>Withdrawals</strong></div>
    ${formatList(withdrawalEvents, "Withdrawal")}
  `;
}

const gameCards = [
  {
    id: "rainline",
    title: "Street Drift",
    description: "Timed 3D drift tournament through tight neon city circuits. Both players get the same map — link drifts, build multipliers, and bank the highest score.",
    mode: "1v1 skill",
    comingSoon: false,
  },
  {
    id: "prime-shot",
    title: "Prime Shot",
    description: "90-second seeded 3D trick-shot duel. Swipe up to charge, release in the green, and chain perfect, rim, bank, speed, and streak bonuses on the same shot order as your opponent.",
    mode: "1v1 skill",
    comingSoon: false,
  },
  {
    id: "midnight-bowling",
    title: "Midnight Bowling",
    description: "90-second seeded 3D bowling duel. Swipe up to bowl, shape your line into the pocket, and chain strikes on the exact same pin layouts as your opponent.",
    mode: "1v1 skill",
    comingSoon: false,
  },
  {
    id: "velocity-run",
    title: "Metro Rush",
    description: "An endless seeded metro sprint. Weave through rail traffic, clear hazards, collect pickups, and outlast the identical course your opponent runs.",
    mode: "1v1 skill",
    comingSoon: false,
  },
  {
    id: "pro-golf",
    title: "Pro Golf",
    description: "One seeded par 3, 4, or 5 hole. Choose your club, aim, and set your spin. Earn distance and finish bonuses on the same course and wind as your opponent.",
    mode: "1v1 skill",
    comingSoon: false,
  },
  {
    id: "kill-the-bird",
    title: "Marsh Hunt",
    description: "90-second seeded 3D marksman duel. Pick off birds across the marsh, manage your reloads, and hit bonus targets on the identical flight order as your opponent.",
    mode: "1v1 skill",
    comingSoon: false,
  },
  {
    id: "paper-glide",
    title: "Paper Glide",
    description: "One seeded paper-plane flight over Harbor City. Pull back, throw, and thread rings, stars and thermals — your opponent gets identical wind and hazards.",
    mode: "1v1 skill",
    comingSoon: false,
  },
];

let hubPanel = 'games';
let resultsWatchTimer = null;
let resultsWatchEpoch = 0;
let resultsWatchRows = [];
let resultsWatchContainer = null;

function stopResultsWatch() {
  clearTimeout(resultsWatchTimer);
  resultsWatchTimer = null;
  resultsWatchEpoch++;
}

function startResultsWatch(matches, container) {
  if (document.getElementById('wagers-content') !== container) return;
  resultsWatchRows = matches;
  resultsWatchContainer = container;
  stopResultsWatch();
  if (currentView !== 'hub' || hubPanel !== 'results' || !currentUser || !matches.length) return;
  const epoch = resultsWatchEpoch;
  const snapshot = (rows) => JSON.stringify(rows.map((row) => [row.id, row.status, row.winner_id, row.settled_at]).sort((a, b) => a[0].localeCompare(b[0])));
  const initial = snapshot(matches);
  const poll = async () => {
    if (epoch !== resultsWatchEpoch || currentView !== 'hub' || hubPanel !== 'results' || !container.isConnected) return;
    if (document.hidden) {
      resultsWatchTimer = setTimeout(poll, 5000);
      return;
    }
    try {
      const { data: latest, error } = await supabaseClient.from('matches')
        .select('id,status,winner_id,settled_at').in('id', matches.map((match) => match.id));
      if (epoch !== resultsWatchEpoch) return;
      if (error) throw error;
      const timedOut = matches.some((match) => {
        const seats = [match.player1_id, match.player2_id, match.player3_id].filter(Boolean).length;
        return match.status !== 'complete' && seats >= (match.max_players || 2)
          && matchDeadlinesExpired(match);
      });
      if (snapshot(latest || []) !== initial || timedOut) {
        await loadAndRenderWagers();
        return;
      }
    } catch (error) {
      console.warn('Result refresh failed', error);
    }
    if (epoch === resultsWatchEpoch) resultsWatchTimer = setTimeout(poll, 5000);
  };
  resultsWatchTimer = setTimeout(poll, 5000);
}

function syncHubPanel() {
  const results = hubPanel === 'results';
  document.body.classList.toggle('results-view', results);
  if (results && resultsWatchContainer === document.getElementById('wagers-content')) startResultsWatch(resultsWatchRows, resultsWatchContainer);
  else stopResultsWatch();
  document.getElementById('hub-games')?.classList.toggle('mobile-panel-hidden', results);
  document.getElementById('wagers-card')?.classList.toggle('mobile-panel-active', results);
  document.querySelectorAll('[data-tab]').forEach((button) => {
    button.classList.toggle('active', button.dataset.tab === hubPanel);
  });
}

function renderHub() {
  const gameArt = {
    "night-shift": { icon: "NIGHT", category: "action" },
    "pro-golf": { icon: "GOLF", category: "sports" },
    "prime-shot": { icon: "SHOT", category: "sports" },
    "kill-the-bird": { icon: "HUNT", category: "action" },
    "paper-glide": { icon: "FLY", category: "sports" },
    "rainline": { icon: "DRIFT", category: "sports" },
  };

  mainContent.innerHTML = `
    <section class="card hub-intro">
      <div class="badge">Skill arcade</div>
      <h2 class="section-title">Pick a game. Set a score. Win.</h2>
      <p class="tagline">Fast skill games built for head-to-head tournaments.</p>
    </section>

    <nav class="hub-category-bar" aria-label="Game categories">
      <button class="hub-category active" data-game-filter="all">All</button>
      <button class="hub-category" data-game-filter="action">Action</button>
      <button class="hub-category" data-game-filter="sports">Sports</button>
    </nav>

    <section class="hub-games-section" id="hub-games">
      <div class="hub-section-heading">
        <h3 class="section-title">Games</h3>
        <span>${gameCards.length} available</span>
      </div>
      <div class="grid hub-game-grid">
        ${gameCards
          .map((g, index) => {
            const art = gameArt[g.id] || { icon: "PLAY", category: "action" };
            return `
          <article class="game-card game-card--${g.id}" data-game-category="${art.category}">
            <button class="game-card-play" data-game-id="${g.id}" aria-label="Play ${g.title}">
              <div class="game-card-media">
                ${art.image ? `<img src="${art.image}" alt="" class="game-card-image" />` : ""}
                <div class="game-card-art"><span>${art.icon}</span></div>
                ${index < 2 ? `<span class="game-ribbon">${index === 0 ? "Featured" : "Premium"}</span>` : ""}
                <span class="game-live-badge"><span class="live-dot"></span>${g.mode === "Live multiplayer" ? "LIVE" : "1V1"}</span>
                <div class="game-card-overlay">
                  <div class="game-title">${g.title}</div>
                  <div class="game-card-cta">Play now</div>
                </div>
              </div>
            </button>
            <div class="game-card-info">
              <div class="game-title">${g.title}</div>
              <div class="game-meta">${g.description}</div>
              <div class="game-card-footer">
                <span class="pill">${g.mode}</span>
                <button class="btn btn-secondary" data-game-id="${g.id}">${g.comingSoon ? "Coming soon" : "Play"}</button>
              </div>
            </div>
          </article>`;
          })
          .join("")}
      </div>
    </section>

    <section class="card mobile-hub-panel" id="wagers-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
        <h3 class="section-title" style="margin-bottom:0;">Tournament Results</h3>
        <div style="display:flex;align-items:center;gap:0.4rem;">
          <div class="wagers-filter-group" style="display:flex;gap:0.35rem;font-size:0.75rem;">
            <button id="wagers-filter-all" class="btn btn-secondary" style="padding:0.2rem 0.7rem;">All</button>
            <button id="wagers-filter-wins" class="btn btn-secondary" style="padding:0.2rem 0.7rem;">Wins</button>
            <button id="wagers-filter-losses" class="btn btn-secondary" style="padding:0.2rem 0.7rem;">Losses</button>
            <button id="wagers-filter-today" class="btn btn-secondary" style="padding:0.2rem 0.7rem;">Today</button>
          </div>
          <button id="wagers-refresh" class="btn btn-secondary" style="padding:0.25rem 0.7rem;font-size:0.75rem;">Refresh</button>

        </div>
      </div>
      <div id="wagers-content" class="small-text" style="margin-top:0.35rem; max-height: 220px; overflow-y: auto;">${
        currentUser
          ? "Loading your recent tournaments..."
          : "Log in and play tournaments to see your results here."
      }</div>
    </section>

  `;

  document.querySelectorAll("[data-game-filter]").forEach((filterBtn) => {
    filterBtn.addEventListener("click", () => {
      const filter = filterBtn.getAttribute("data-game-filter");
      document.querySelectorAll("[data-game-filter]").forEach((btn) => btn.classList.toggle("active", btn === filterBtn));
      document.querySelectorAll("[data-game-category]").forEach((card) => {
        card.hidden = filter !== "all" && card.getAttribute("data-game-category") !== filter;
      });
    });
  });

  syncHubPanel();

  document.querySelectorAll("[data-game-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-game-id");
      const game = gameCards.find((g) => g.id === id);
      if (!game || game.comingSoon) {
        alert("This game is still being built.");
        return;
      }
      currentGameId = id;
      currentView = "game";
      render();
      // On phones, entering a game from the hub should immediately lock it to
      // fullscreen so the canvas isn't buried under browser chrome / scroll.
      if (isTouchDevice() && document.body.classList.contains('immersive-play')) {
        enterGameFullscreen().catch((err) => console.error("Auto fullscreen failed", err));
      }
    });
  });

  if (supabaseClient && currentUser) {
    loadAndRenderWagers().catch((err) => console.error(err));

    const refreshBtn = document.getElementById("wagers-refresh");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => {
        loadAndRenderWagers().catch((err) => console.error(err));
      });
    }

    const filterAll = document.getElementById("wagers-filter-all");
    const filterWins = document.getElementById("wagers-filter-wins");
    const filterLosses = document.getElementById("wagers-filter-losses");
    const filterToday = document.getElementById("wagers-filter-today");

    if (filterAll) {
      filterAll.addEventListener("click", () => {
        wagersFilter = "all";
        loadAndRenderWagers().catch((err) => console.error(err));
      });
    }
    if (filterWins) {
      filterWins.addEventListener("click", () => {
        wagersFilter = "wins";
        loadAndRenderWagers().catch((err) => console.error(err));
      });
    }
    if (filterLosses) {
      filterLosses.addEventListener("click", () => {
        wagersFilter = "losses";
        loadAndRenderWagers().catch((err) => console.error(err));
      });
    }
    if (filterToday) {
      filterToday.addEventListener("click", () => {
        wagersFilter = "today";
        loadAndRenderWagers().catch((err) => console.error(err));
      });
    }

  }
}

// --- Game screen + games ---

let flappyState = null;
let flappyMessageHandler = null;

let speedDashState = null;
let speedDashAnimId = null;
let speedDashSubscription = null;

let germsState = null;
let nightShiftState = null;
let nightShiftMessageHandler = null;
let geometryRushState = null;
let geometryRushMessageHandler = null;
let colorRushState = null;
let colorRushMessageHandler = null;
let speedMinesweeperState = null;
let speedMinesweeperMessageHandler = null;
let proGolfState = null;
let proGolfMessageHandler = null;
let primeShotState = null;
let primeShotMessageHandler = null;
let primeShotFinalSubmit = null;
let primeShotContinuePending = false;
let killTheBirdState = null;
let killTheBirdMessageHandler = null;
let paperGlideState = null;
let paperGlideMessageHandler = null;
let paperGlideFinalSubmit = null;
let paperGlideContinuePending = false;
let killTheBirdFinalSubmit = null;
let killTheBirdContinuePending = false;
let midnightBowlingState = null;
let midnightBowlingMessageHandler = null;
let midnightBowlingFinalSubmit = null;
let midnightBowlingContinuePending = false;
let velocityRunState = null;
let velocityRunMessageHandler = null;
let velocityRunFinalSubmit = null;
let velocityRunContinuePending = false;
let rainlineState = null;
let rainlineMessageHandler = null;
let rainlineBootTimer = null;
let rainlineStatusTimer = null;
let rainlineReloadTimer = null;
let rainlineBootAttempts = 0;
let rainlineReady = false;
let rainlineVisibilityHandler = null;
let rainlineHiddenAt = 0;
let rainlineFinalSubmit = null;
let rainlineContinuePending = false;
let germsWagerMode = "cash"; // "coin" or "cash" (coin wagers hidden for now)
const RAINLINE_TRACK_IDS = ["city", "harbor", "switchback", "district", "terminal", "ridgeline", "dockside", "crescent"];
const PRIME_SHOT_MATCH_TIMEOUT_MS = 180000;
const KILL_THE_BIRD_MATCH_TIMEOUT_MS = 180000;
const PAPER_GLIDE_MATCH_TIMEOUT_MS = 150000;
const MIDNIGHT_BOWLING_MATCH_TIMEOUT_MS = 180000;
const VELOCITY_RUN_MATCH_TIMEOUT_MS = 300000;

function lockGameArea() {
  const root = document.getElementById("game-root");
  if (!root) return;
  const iframe = root.querySelector("iframe");
  const host = iframe ? iframe.parentElement : root.firstElementChild;
  if (!host) return;
  if (iframe && !iframe.dataset.lockedSrc) {
    iframe.dataset.lockedSrc = iframe.src;
    iframe.src = "about:blank";
  }
  host.hidden = true;
  host.dataset.gameHost = "true";
}

function requestCurrentGameScore() {
  const iframe = document.querySelector('#game-root iframe');
  if (!iframe) {
    const value = Number(document.querySelector('#game-root .chicken-score')?.textContent);
    return Number.isFinite(value) ? Promise.resolve(value) : Promise.reject(new Error('Current score is unavailable.'));
  }
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const listener = (event) => {
      if (event.source !== iframe.contentWindow || event.data?.type !== 'arcade-score-response' || event.data.requestId !== requestId) return;
      const value = event.data.score;
      if (!Number.isSafeInteger(value) || value < 0) return;
      clearTimeout(timeout);
      window.removeEventListener('message', listener);
      resolve(value);
    };
    const timeout = setTimeout(() => {
      window.removeEventListener('message', listener);
      reject(new Error('The game has not responded. Please try again once it has loaded.'));
    }, 2000);
    window.addEventListener('message', listener);
    iframe.contentWindow.postMessage({ type: 'arcade-score-request', requestId }, '*');
  });
}

let timedMatchSubmitting = false;

function formatMatchClock(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function activeTimedMatch() {
  if (currentGameId === 'pro-golf') return { state: proGolfState, scoreId: 'pro-golf-score', resultId: 'pro-golf-wager-result', timeoutMs: MATCH_TIMEOUT_MS };
  if (currentGameId === 'prime-shot') return { state: primeShotState, scoreId: 'prime-shot-score', resultId: 'prime-shot-wager-result', timeoutMs: PRIME_SHOT_MATCH_TIMEOUT_MS };
  if (currentGameId === 'kill-the-bird') return { state: killTheBirdState, scoreId: 'kill-the-bird-score', resultId: 'kill-the-bird-wager-result', timeoutMs: KILL_THE_BIRD_MATCH_TIMEOUT_MS };
  if (currentGameId === 'paper-glide') return { state: paperGlideState, scoreId: 'paper-glide-score', resultId: 'paper-glide-wager-result', timeoutMs: PAPER_GLIDE_MATCH_TIMEOUT_MS };
  if (currentGameId === 'midnight-bowling') return { state: midnightBowlingState, scoreId: 'midnight-bowling-score', resultId: 'midnight-bowling-wager-result', timeoutMs: MIDNIGHT_BOWLING_MATCH_TIMEOUT_MS };
  if (currentGameId === 'velocity-run') return { state: velocityRunState, scoreId: 'velocity-run-score', resultId: 'velocity-run-wager-result', timeoutMs: VELOCITY_RUN_MATCH_TIMEOUT_MS };
  if (currentGameId === 'rainline') return { state: rainlineState, scoreId: 'rainline-score', resultId: 'rainline-wager-result', timeoutMs: RAINLINE_MATCH_TIMEOUT_MS };
  return null;
}

async function submitTimedOutMatch(completionMessage = 'Time expired. Your latest recorded score was submitted.', scoreOverride = null, exitAfterSubmission = true) {
  const active = activeTimedMatch();
  const state = active?.state;
  if (timedMatchSubmitting || !state?.inWager || !state.matchId || !state.playerSlot) return;
  timedMatchSubmitting = true;
  try {
    let score = Number.isSafeInteger(scoreOverride) && scoreOverride >= 0
      ? scoreOverride
      : Number.isSafeInteger(state.latestScore) && state.latestScore >= 0
        ? state.latestScore
        : Number(document.getElementById(active.scoreId)?.textContent);
    if (!Number.isSafeInteger(scoreOverride)) {
      try {
        score = await requestCurrentGameScore();
      } catch (_) {
        // Fall back to the score shown by the hub if the iframe cannot respond.
      }
    }
    if (!Number.isSafeInteger(score) || score < 0) score = 0;
    await submitMatchScore(state.matchId, state.playerSlot, score, true);
    state.gameOverReported = true;
    state.inWager = false;
    if (exitAfterSubmission) {
      exitGameFullscreen();
      stopAllGames();
      currentView = 'hub';
      currentGameId = null;
      hubPanel = 'results';
      render();
      alert(completionMessage);
    }
  } catch (error) {
    console.error('Timed score submission failed', error);
    const resultEl = document.getElementById(active.resultId);
    if (resultEl) resultEl.textContent = 'Time expired. Retrying score submission — do not close this page.';
  } finally {
    timedMatchSubmitting = false;
  }
}

function updateTimedMatchTimer(timerEl) {
  if (!timerEl) return;
  const active = activeTimedMatch();
  const state = active?.state;
  const enabled = Boolean(state?.inWager && state.matchStartedAt);
  timerEl.hidden = !enabled;
  if (!enabled) return;
  const timeoutStartedAt = currentGameId === 'velocity-run' ? (state.lastScoreAt || state.matchStartedAt) : state.matchStartedAt;
  const remaining = new Date(timeoutStartedAt).getTime() + (active?.timeoutMs || MATCH_TIMEOUT_MS) - Date.now();
  timerEl.textContent = remaining > 0 ? `${currentGameId === 'velocity-run' ? 'Idle' : 'Time'} ${formatMatchClock(remaining)}` : 'Time expired';
  timerEl.classList.toggle('play-timer-expired', remaining <= 30000);
  if (remaining <= 0) void submitTimedOutMatch(undefined, null, currentGameId !== 'rainline');
}

function showPlayConfirmation({ title, message, confirmText }) {
  return new Promise((resolve) => {
    const shell = document.getElementById('game-shell');
    if (!shell) return resolve(false);
    const overlay = document.createElement('div');
    overlay.className = 'play-confirm';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = `
      <div class="play-confirm-card">
        <div class="play-confirm-kicker">Tournament</div>
        <h3>${escapeResultText(title)}</h3>
        <p>${escapeResultText(message)}</p>
        <div class="play-confirm-actions">
          <button type="button" class="btn btn-secondary" data-play-cancel>Keep playing</button>
          <button type="button" class="btn btn-primary" data-play-confirm>${escapeResultText(confirmText)}</button>
        </div>
      </div>`;
    const close = (answer) => {
      overlay.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(answer);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close(false);
    };
    overlay.addEventListener('keydown', onKey);
    overlay.querySelector('[data-play-cancel]').addEventListener('click', () => close(false));
    overlay.querySelector('[data-play-confirm]').addEventListener('click', () => close(true));
    shell.append(overlay);
    requestAnimationFrame(() => overlay.querySelector('[data-play-confirm]').focus());
  });
}

function unlockGameArea() {
  document.getElementById("game-shell")?.classList.add("game-started");
  const gameFrame = document.querySelector('#game-root iframe');
  if (gameFrame) {
    gameFrame.parentElement.dataset.gameHost = 'true';
    if (gameFrame.dataset.lockedSrc) {
      const lockedSrc = gameFrame.dataset.lockedSrc;
      delete gameFrame.dataset.lockedSrc;
      if (gameFrame.src !== lockedSrc) gameFrame.src = lockedSrc;
    }
    if (gameFrame.id === 'rainline-iframe') armRainlineBootWatchdog(gameFrame);
  }
  document.body.classList.add('immersive-play');
  const shell = document.getElementById('game-shell');
  if (!document.fullscreenElement && shell?.requestFullscreen) shell.requestFullscreen().catch(() => {});
  window.scrollTo(0, 0);
  if (!document.getElementById('play-toolbar')) {
    const toolbar = document.createElement('div');
    toolbar.id = 'play-toolbar';
    const score = document.createElement('strong');
    score.textContent = 'Score: 0';
    const timer = document.createElement('span');
    timer.id = 'play-timer';
    timer.hidden = true;
    const source = document.querySelector('#game-root .chicken-score');
    if (source) {
      const sync = () => { score.textContent = `Score: ${source.textContent}`; };
      sync();
      const observer = new MutationObserver(sync);
      observer.observe(source, { childList: true, characterData: true, subtree: true });
    }
    let polling = false;
    const poll = setInterval(async () => {
      if (!document.body.contains(toolbar)) { clearInterval(poll); return; }
      if (polling) return;
      polling = true;
      try { score.textContent = `Score: ${await requestCurrentGameScore()}`; } catch (_) {}
      updateTimedMatchTimer(timer);
      polling = false;
    }, 500);
    const exit = document.createElement('button');
    exit.className = 'btn btn-secondary';
    exit.textContent = 'Forfeit / Exit';
    exit.onclick = async () => {
      const states = { 'pro-golf': proGolfState, 'prime-shot': primeShotState, 'kill-the-bird': killTheBirdState, 'paper-glide': paperGlideState, 'midnight-bowling': midnightBowlingState, 'rainline': rainlineState, 'velocity-run': velocityRunState, 'night-shift': nightShiftState };
      const state = states[currentGameId];
      const confirmed = await showPlayConfirmation(state?.inWager
        ? {
            title: 'Forfeit this match?',
            message: 'This will end your round and submit your current score. Your opponent can still finish their own timer.',
            confirmText: 'Forfeit match',
          }
        : {
            title: 'Exit practice?',
            message: 'Practice scores are not submitted and this round cannot be resumed.',
            confirmText: 'Exit practice',
          });
      if (!confirmed) return;
      exit.disabled = true;
      try {
        if (state?.inWager && state.matchId && state.playerSlot) {
          const value = await requestCurrentGameScore();
          await submitMatchScore(state.matchId, state.playerSlot, value);
        }
        exitGameFullscreen();
        stopAllGames();
        currentView = 'hub';
        currentGameId = null;
        render();
      } catch (error) {
        alert(error.message || 'Score submission failed. Please try again.');
        exit.disabled = false;
      }
    };
    toolbar.append(score, timer, exit);
    const shell = document.getElementById('game-shell');
    shell?.append(toolbar);
    const warning = document.createElement('div');
    warning.id = 'play-warning';
    warning.className = [proGolfState, primeShotState, killTheBirdState, paperGlideState, midnightBowlingState, velocityRunState, rainlineState, nightShiftState].some((state) => state?.inWager) ? 'play-warning-active' : '';
    warning.textContent = 'Do not close or refresh during the match. Active rounds cannot be rejoined; your latest saved score may be submitted when time expires.';
    shell?.append(warning);
    setTimeout(() => warning.classList.add('play-warning-hide'), 6000);
  }
  document.querySelectorAll('[data-game-host]').forEach((host) => { host.hidden = false; });
  const iframe = document.querySelector("#game-root iframe[data-locked-src]");
  if (iframe) {
    iframe.src = iframe.dataset.lockedSrc;
    delete iframe.dataset.lockedSrc;
  }
}

function prepareGameLobby() {
  const root = document.getElementById('game-root');
  const top = root?.querySelector('.germs-top');
  const practice = document.getElementById('game-practice');
  const wager = top?.querySelector('[id$="-wager"]');
  if (!top || !wager) return;
  if (practice) { practice.classList.add('lobby-practice'); top.append(practice); }
  const leaderboard = root.querySelector('[id$="-leaderboard"]');
  if (leaderboard && !leaderboard.closest('[data-leaderboard-card]')) {
    const heading = leaderboard.previousElementSibling;
    const card = document.createElement('section');
    card.className = 'card';
    card.dataset.leaderboardCard = 'true';
    top.after(card);
    if (heading?.querySelector('[id$="-leaderboard-refresh"]')) card.append(heading);
    card.append(leaderboard);
  }
}

function renderGameScreen() {
  const game = gameCards.find((g) => g.id === currentGameId);
  if (!game) {
    currentView = "hub";
    currentGameId = null;
    render();
    return;
  }

  mainContent.innerHTML = `
    <section class="card game-shell" id="game-shell">
      <div class="game-shell-header">
        <div class="game-shell-header-main">
          <div class="small-text">Playing</div>
          <div class="game-shell-title-row">
            <h2 class="section-title">${game.title}</h2>
            <span class="pill game-mode-pill">${game.mode}</span>
          </div>
        </div>
        <div class="game-shell-header-actions">
          <button class="btn btn-secondary" id="game-practice">Practice</button>
          <button class="btn btn-secondary" id="back-to-hub">Back to games</button>
        </div>
      </div>
      <p class="tagline">${game.description}</p>
      <div id="game-root" class="game-root"></div>
    </section>
  `;

  const backBtn = document.getElementById("back-to-hub");
  const shell = document.getElementById("game-shell");
  const fullscreenBtn = document.getElementById("game-fullscreen-toggle");

  if (backBtn) {
    backBtn.addEventListener("click", () => {
      exitGameFullscreen();
      stopAllGames();
      currentView = "hub";
      currentGameId = null;
      render();
    });
  }

  if (fullscreenBtn && shell) {
    fullscreenBtn.addEventListener("click", () => {
      toggleGameFullscreen();
    });
  }

  const practiceBtn = document.getElementById("game-practice");
  if (practiceBtn) {
    practiceBtn.addEventListener("click", () => {
      // stopAllGames clears every wager state, so this remount is pure free
      // play — no match seed, no score submission.
      try { stopAllGames(); } catch (e) { console.error(e); }
      exitGameFullscreen();
      renderGameScreen();
      unlockGameArea();
    });
  }

  if (currentGameId === "night-shift") {
    mountNightShift();
  } else if (currentGameId === "pro-golf") {
    mountProGolf();
  } else if (currentGameId === "prime-shot") {
    mountPrimeShot();
  } else if (currentGameId === "kill-the-bird") {
    mountKillTheBird();
  } else if (currentGameId === "paper-glide") {
    mountPaperGlide();
  } else if (currentGameId === "midnight-bowling") {
    mountMidnightBowling();
  } else if (currentGameId === "velocity-run") {
    mountVelocityRun();
  } else if (currentGameId === "rainline") {
    mountRainline();
  } else {
    const root = document.getElementById("game-root");
    root.textContent = "Prototype coming soon.";
  }

  // The game stays locked behind an overlay until the player picks Start
  // Tournament (any *-wager button) or Practice — no free preview play.
  const inWager = [proGolfState, primeShotState, killTheBirdState, paperGlideState, midnightBowlingState, velocityRunState, rainlineState, nightShiftState].some((s) => s?.inWager);
  if (!inWager) {
    prepareGameLobby();
    lockGameArea();
  } else unlockGameArea();
  shell.addEventListener("click", async (e) => {
    if (!e.target?.id?.endsWith('-wager')) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const check = setInterval(() => {
      if (!document.body.contains(shell)) { clearInterval(check); return; }
      const active = [proGolfState, primeShotState, killTheBirdState, paperGlideState, midnightBowlingState, velocityRunState, rainlineState, nightShiftState].some((state) => state?.inWager);
      if (active) { clearInterval(check); unlockGameArea(); }
    }, 100);
    setTimeout(() => clearInterval(check), 30000);
  });
}

function mountAvoidGerms() {
  const root = document.getElementById("game-root");
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score</div>
        <div class="chicken-score" id="germs-score">0</div>

        <div class="mode-toggle" id="germs-mode-toggle" style="display:none;gap:0.25rem;margin-bottom:0.35rem;">
          <button class="btn btn-secondary" id="germs-mode-coin" style="padding:0.2rem 0.6rem;font-size:0.75rem;">Coins</button>
          <button class="btn btn-secondary active" id="germs-mode-cash" style="padding:0.2rem 0.6rem;font-size:0.75rem;">Cash</button>
        </div>

        <button class="btn btn-secondary" id="germs-wager">Start Match</button>

        <div id="germs-coin-controls" style="display:none;">
          <div class="bet-controls">
            <button class="bet-btn" id="germs-bet-down">-</button>
            <span class="bet-label" id="germs-bet-label">Entry fee: 100</span>
            <button class="bet-btn" id="germs-bet-up">+</button>
          </div>
          <div class="small-text" id="germs-payout" style="margin-top:0.15rem; min-height:1em;"></div>
        </div>

        <div id="germs-cash-controls" style="display:none;">
          <div class="bet-controls">
            <button class="bet-btn" id="germs-cash-down">-</button>
            <span class="bet-label" id="germs-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="germs-cash-up">+</button>
          </div>
          <div class="small-text" id="germs-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>

      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Avoid the Germs</h3>
          <button id="germs-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="germs-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>

      <div id="avoid-germs-container" class="avoid-germs-container"></div>
      <div class="small-text" style="margin-top:0.5rem;">Click Start Match to enter a wager, then click inside the game to dodge germs and collect rings.</div>
      <div class="small-text" id="germs-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="germs-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  if (window.AvoidGerms) {
    window.AvoidGerms.mount("avoid-germs-container", {
      onScoreChange: (score) => {
        if (germsState) germsState.score = score;
        const scoreEl = document.getElementById("germs-score");
        if (scoreEl) scoreEl.textContent = score;
      },
      onGameOver: (score) => {
        if (germsState) germsState.score = score;
        handleGermsGameOver(score);
      },
    });
  } else {
    const container = document.getElementById("avoid-germs-container");
    if (container) container.textContent = "Failed to load game engine. Please refresh and try again.";
  }

  const wagerBtn = document.getElementById("germs-wager");
  if (wagerBtn) {
    wagerBtn.addEventListener("click", handleGermsWagerClick);
  }

  const coinToggle = document.getElementById("germs-mode-coin");
  const cashToggle = document.getElementById("germs-mode-cash");
  if (coinToggle) coinToggle.addEventListener("click", () => setGermsWagerMode("coin"));
  if (cashToggle) cashToggle.addEventListener("click", () => setGermsWagerMode("cash"));

  const betDown = document.getElementById("germs-bet-down");
  const betUp = document.getElementById("germs-bet-up");
  if (betDown) betDown.addEventListener("click", () => decreaseWagerAmount());
  if (betUp) betUp.addEventListener("click", () => increaseWagerAmount());

  const cashDown = document.getElementById("germs-cash-down");
  const cashUp = document.getElementById("germs-cash-up");
  if (cashDown) cashDown.addEventListener("click", () => decreaseCashEntry());
  if (cashUp) cashUp.addEventListener("click", () => increaseCashEntry());

  setGermsWagerMode(germsWagerMode);
  updateWagerButtons();
  updateGermsCashUI();

  loadLeaderboardForGame("avoid-germs", "germs-leaderboard");
  const lbRefresh = document.getElementById("germs-leaderboard-refresh");
  if (lbRefresh) {
    lbRefresh.addEventListener("click", () => {
      loadLeaderboardForGame("avoid-germs", "germs-leaderboard");
    });
  }

  // Re-attach pending wager UI state if a render() happened mid-wager
  if (germsState && germsState.inWager) {
    if (wagerBtn) wagerBtn.style.display = "none";
    const modeToggle = document.getElementById("germs-mode-toggle");
    if (modeToggle) modeToggle.style.display = "none";
    if (germsState.serverSeedHash) {
      const pfEl = document.getElementById("germs-provably-fair");
      if (pfEl) {
        pfEl.style.display = "block";
        pfEl.innerHTML = renderProvablyFairBadge(germsState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(germsState.serverSeedHash, germsState.serverSeed, germsState.matchId);
      }
    }
  }
}

async function handleGermsWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }

  const canPlay = await checkBanBeforeGame('avoid_germs');
  if (!canPlay) return;

  const btn = document.getElementById("germs-wager");
  if (!btn) return;
  const modeToggle = document.getElementById("germs-mode-toggle");

  const isCashMode = germsWagerMode === "cash";
  const wagerAmount = isCashMode ? null : getCurrentWagerAmount();
  const cashEntry = isCashMode ? getCurrentCashEntry() : null;

  const now = Date.now();
  const last = lastWagerAtByGame["avoid-germs"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    const remaining = Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000);
    alert(`Please wait ${remaining}s before starting another Avoid the Germs tournament.`);
    return;
  }

  if (germsState && germsState.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }

  if (isCashMode) {
    if ((currentUser.cash_balance ?? 0) < cashEntry) {
      alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
      return;
    }
  } else {
    if ((currentUser.coin_balance ?? 0) < wagerAmount) {
      alert(`Not enough coins for a ${wagerAmount}-coin wager.`);
      return;
    }
  }

  btn.disabled = true;
  btn.style.display = "none";
  if (modeToggle) {
    modeToggle.style.display = "none";
  }

  try {
    let match, slot;

    if (isCashMode) {
      match = await createCashMatchForGame("avoid-germs", cashEntry);
      if (!match) {
        throw new Error("Could not create cash match.");
      }
      slot = match.player2_id === currentUser.id ? "player2" : "player1";
    } else {
      const result = await findOrCreateGermsMatch(wagerAmount);
      match = result.match;
      slot = result.slot;
      if (!match || !slot) {
        throw new Error("Could not start or join a wager match.");
      }
    }

    pendingGermsJoin = { matchId: match.id, slot, isCashMode, cashEntry };
    lastWagerAtByGame["avoid-germs"] = now;

    // Set state BEFORE triggering any balance refresh below, since
    // adjustCurrentUserCoins/loadCurrentUser trigger a full re-render that
    // remounts the game screen. mountAvoidGerms() checks germsState.inWager
    // to keep the wager button/toggle hidden on the freshly rendered DOM.
    germsState = germsState || {};
    germsState.inWager = true;
    germsState.matchId = match.id;
    germsState.playerSlot = slot;
    germsState.opponentName = null;
    germsState.gameOverReported = false;
    germsState.score = 0;
    germsState.wagerAmount = isCashMode ? null : wagerAmount;
    germsState.cashEntry = isCashMode ? cashEntry : null;
    germsState.isCashMode = isCashMode;
    germsState.provablyFairId = match.provablyFairId || null;
    germsState.serverSeedHash = match.serverSeedHash || null;
    germsState.serverSeed = match.serverSeed || null;
    germsState.antiCheatSession = AntiCheat.createSession('avoid_germs', match.id, currentUser.id);

    await loadCurrentUser();

    try {
      const oppId = slot === "player1" ? match.player2_id : match.player1_id;
      if (oppId) {
        const { data: oppProfile, error: oppError } = await supabaseClient
          .from("profiles")
          .select("username")
          .eq("id", oppId)
          .maybeSingle();
        if (!oppError && oppProfile) {
          germsState.opponentName = oppProfile.username || "Unknown player";
        }
      }
    } catch (e) {
      console.error("Failed to load opponent for Germs wager banner", e);
    }

    // Force a fresh run for this wager (skips MainMenu, resets score to 0)
    if (window.AvoidGerms) {
      window.AvoidGerms.restart();
    }

    const resultEl = document.getElementById("germs-wager-result");
    if (resultEl) {
      const modeLabel = isCashMode ? `$${cashEntry.toFixed(2)} cash` : `${wagerAmount}-coin`;
      resultEl.textContent =
        slot === "player2"
          ? `Match found (${modeLabel})! Finish your run to record your score.`
          : `Match created (${modeLabel}). Finish your run to record your score.`;
    }

    const pfEl = document.getElementById("germs-provably-fair");
    if (pfEl && germsState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(germsState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(germsState.serverSeedHash, null, germsState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(germsState && germsState.inWager)) {
      btn.disabled = false;
    }
  }
}

async function handleGermsGameOver(score) {
  if (
    !supabaseClient ||
    !currentUser ||
    !germsState?.inWager ||
    !germsState.matchId ||
    !germsState.playerSlot ||
    germsState.gameOverReported
  ) {
    return;
  }

  germsState.gameOverReported = true;
  germsState.score = score;

  const wasCashMode = germsState.isCashMode;
  const cashEntry = germsState.cashEntry;

  try {
    await submitMatchScore(germsState.matchId, germsState.playerSlot, score);
    const resultEl = document.getElementById("germs-wager-result");
    if (resultEl) {
      const modeLabel = wasCashMode && cashEntry ? `$${cashEntry.toFixed(2)} cash` : "coin";
      resultEl.textContent = `${modeLabel} run finished. Score: ${score}. Awaiting other player...`;
    }

    if (germsState.provablyFairId) {
      await ProvablyFair.revealGame(germsState.provablyFairId);
      const pfEl = document.getElementById("germs-provably-fair");
      if (pfEl && germsState.serverSeedHash && germsState.serverSeed) {
        pfEl.innerHTML = renderProvablyFairBadge(germsState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(germsState.serverSeedHash, germsState.serverSeed, germsState.matchId);
      }
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to submit wager score.");
  } finally {
    germsState.inWager = false;
    germsState.matchId = null;
    germsState.playerSlot = null;
    germsState.isCashMode = false;
    germsState.cashEntry = null;

    pendingGermsJoin = null;

    const btn = document.getElementById("germs-wager");
    if (btn) {
      btn.disabled = false;
      btn.style.display = "";
    }
    const modeToggle = document.getElementById("germs-mode-toggle");
    if (modeToggle) {
      modeToggle.style.display = "";
    }
    setGermsWagerMode(germsWagerMode);
  }
}

function mountNightShift() {
  const root = document.getElementById("game-root");
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Best score this run: wave reached + zombies slain</div>
        <div class="chicken-score" id="night-shift-score">Wave 0 · 0 kills</div>

        <button class="btn btn-secondary" id="night-shift-wager">Start Match</button>

        <div id="night-shift-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="night-shift-cash-down">-</button>
            <span class="bet-label" id="night-shift-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="night-shift-cash-up">+</button>
          </div>
          <div class="small-text" id="night-shift-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>

      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Night Shift</h3>
          <button id="night-shift-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="night-shift-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>

      <div class="night-shift-frame-wrap" style="position:relative;width:100%;aspect-ratio:16/9;background:#000;border-radius:8px;overflow:hidden;">
        <iframe
          id="night-shift-iframe"
          src="games/night-shift/night-shift.html"
          style="width:100%;height:100%;border:0;display:block;"
          allow="autoplay"
        ></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Click Start Match to enter a cash wager, then click inside the game and press "BEGIN THE SHIFT" to play. Survive as many endless zombie waves as you can — the game never ends until you fall, so your final wave and kill count are submitted as your score.</div>
      <div class="small-text" id="night-shift-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="night-shift-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  const wagerBtn = document.getElementById("night-shift-wager");
  if (wagerBtn) {
    wagerBtn.addEventListener("click", handleNightShiftWagerClick);
  }

  const cashDown = document.getElementById("night-shift-cash-down");
  const cashUp = document.getElementById("night-shift-cash-up");
  if (cashDown) cashDown.addEventListener("click", () => decreaseCashEntry());
  if (cashUp) cashUp.addEventListener("click", () => increaseCashEntry());

  updateNightShiftCashUI();

  loadLeaderboardForGame("night-shift", "night-shift-leaderboard");
  const lbRefresh = document.getElementById("night-shift-leaderboard-refresh");
  if (lbRefresh) {
    lbRefresh.addEventListener("click", () => {
      loadLeaderboardForGame("night-shift", "night-shift-leaderboard");
    });
  }

  if (nightShiftMessageHandler) {
    window.removeEventListener("message", nightShiftMessageHandler);
  }
  nightShiftMessageHandler = (event) => {
    if (!event.data || event.data.type !== "nightshift-gameover") return;
    const iframe = document.getElementById("night-shift-iframe");
    if (!iframe || event.source !== iframe.contentWindow) return;

    const wave = Number(event.data.wave) || 0;
    const kills = Number(event.data.kills) || 0;
    const survivedSeconds = Number(event.data.survivedSeconds) || 0;
    const scoreEl = document.getElementById("night-shift-score");
    if (scoreEl) scoreEl.textContent = `Wave ${wave} · ${kills} kills`;

    // Score weights wave far above kills so reaching a higher wave always
    // beats more kills at a lower wave (waves double in size each time).
    const score = wave * 100000 + kills;
    handleNightShiftGameOver(score, wave, kills, survivedSeconds);
  };
  window.addEventListener("message", nightShiftMessageHandler);

  // Re-attach pending wager UI state if a render() happened mid-wager
  if (nightShiftState && nightShiftState.inWager) {
    if (wagerBtn) wagerBtn.style.display = "none";
    if (nightShiftState.serverSeedHash) {
      const pfEl = document.getElementById("night-shift-provably-fair");
      if (pfEl) {
        pfEl.style.display = "block";
        pfEl.innerHTML = renderProvablyFairBadge(nightShiftState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(nightShiftState.serverSeedHash, nightShiftState.serverSeed, nightShiftState.matchId);
      }
    }
  }
}

function updateNightShiftCashUI() {
  const entry = getCurrentCashEntry();
  const total = entry * 2;
  const fee = total * 0.15;
  const payout = total - fee;

  const cashLabel = document.getElementById("night-shift-cash-label");
  if (cashLabel) {
    cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  }
  const cashPayout = document.getElementById("night-shift-cash-payout");
  if (cashPayout) {
    cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  }
  const cashUp = document.getElementById("night-shift-cash-up");
  const cashDown = document.getElementById("night-shift-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleNightShiftWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }

  const canPlay = await checkBanBeforeGame('night_shift');
  if (!canPlay) return;

  const btn = document.getElementById("night-shift-wager");
  if (!btn) return;

  const cashEntry = getCurrentCashEntry();

  const now = Date.now();
  const last = lastWagerAtByGame["night-shift"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    const remaining = Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000);
    alert(`Please wait ${remaining}s before starting another Night Shift tournament.`);
    return;
  }

  if (nightShiftState && nightShiftState.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }

  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";

  try {
    const match = await createCashMatchForGame("night-shift", cashEntry);
    if (!match) {
      throw new Error("Could not create cash match.");
    }
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";

    lastWagerAtByGame["night-shift"] = now;

    nightShiftState = nightShiftState || {};
    nightShiftState.inWager = true;
    nightShiftState.matchId = match.id;
    nightShiftState.playerSlot = slot;
    nightShiftState.gameOverReported = false;
    nightShiftState.cashEntry = cashEntry;
    nightShiftState.provablyFairId = match.provablyFairId || null;
    nightShiftState.serverSeedHash = match.serverSeedHash || null;
    nightShiftState.serverSeed = match.serverSeed || null;

    await loadCurrentUser();

    // Force a fresh run for this wager (skips the start screen, resets score to 0)
    const iframe = document.getElementById("night-shift-iframe");
    if (iframe && iframe.contentWindow) {
      iframe.contentWindow.postMessage({ type: "nightshift-start-wager" }, "*");
    }

    const scoreEl = document.getElementById("night-shift-score");
    if (scoreEl) scoreEl.textContent = "Wave 0 · 0 kills";

    const resultEl = document.getElementById("night-shift-wager-result");
    if (resultEl) {
      resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Survive as long as you can — your final wave/kills are your score.`;
    }

    const pfEl = document.getElementById("night-shift-provably-fair");
    if (pfEl && nightShiftState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(nightShiftState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(nightShiftState.serverSeedHash, null, nightShiftState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(nightShiftState && nightShiftState.inWager)) {
      btn.disabled = false;
    }
  }
}

async function handleNightShiftGameOver(score, wave, kills, survivedSeconds) {
  if (
    !supabaseClient ||
    !currentUser ||
    !nightShiftState?.inWager ||
    !nightShiftState.matchId ||
    !nightShiftState.playerSlot ||
    nightShiftState.gameOverReported
  ) {
    return;
  }

  nightShiftState.gameOverReported = true;

  const cashEntry = nightShiftState.cashEntry;

  try {
    await submitMatchScore(nightShiftState.matchId, nightShiftState.playerSlot, score);
    const resultEl = document.getElementById("night-shift-wager-result");
    if (resultEl) {
      resultEl.textContent = `$${cashEntry.toFixed(2)} cash run finished. Wave ${wave}, ${kills} kills. Awaiting other player...`;
    }

    if (nightShiftState.provablyFairId) {
      await ProvablyFair.revealGame(nightShiftState.provablyFairId);
      const pfEl = document.getElementById("night-shift-provably-fair");
      if (pfEl && nightShiftState.serverSeedHash && nightShiftState.serverSeed) {
        pfEl.innerHTML = renderProvablyFairBadge(nightShiftState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(nightShiftState.serverSeedHash, nightShiftState.serverSeed, nightShiftState.matchId);
      }
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to submit wager score.");
  } finally {
    nightShiftState.inWager = false;
    nightShiftState.matchId = null;
    nightShiftState.playerSlot = null;
    nightShiftState.cashEntry = null;

    const btn = document.getElementById("night-shift-wager");
    if (btn) {
      btn.disabled = false;
      btn.style.display = "";
    }
  }
}

function mountGeometryRush() {
  const root = document.getElementById("game-root");
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="geometry-rush-score">0</div>

        <button class="btn btn-secondary" id="geometry-rush-wager">Start Match</button>

        <div id="geometry-rush-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="geometry-rush-cash-down">-</button>
            <span class="bet-label" id="geometry-rush-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="geometry-rush-cash-up">+</button>
          </div>
          <div class="small-text" id="geometry-rush-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>

      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Geometry Rush</h3>
          <button id="geometry-rush-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="geometry-rush-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>

      <div class="geometry-rush-frame-wrap">
        <iframe
          id="geometry-rush-iframe"
          src="games/geometry-rush/index.html"
          allow="autoplay"
        ></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Click Start Match for a fresh cash run, then click START inside the game and use Space / Arrow Up / click / tap to jump over spikes and blocks. One hit ends the run — your final score is shown and submitted.</div>
      <div class="small-text" id="geometry-rush-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="geometry-rush-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  const wagerBtn = document.getElementById("geometry-rush-wager");
  if (wagerBtn) {
    wagerBtn.addEventListener("click", handleGeometryRushWagerClick);
  }

  const cashDown = document.getElementById("geometry-rush-cash-down");
  const cashUp = document.getElementById("geometry-rush-cash-up");
  if (cashDown) cashDown.addEventListener("click", () => decreaseCashEntry());
  if (cashUp) cashUp.addEventListener("click", () => increaseCashEntry());

  updateGeometryRushCashUI();

  loadLeaderboardForGame("geometry-rush", "geometry-rush-leaderboard");
  const lbRefresh = document.getElementById("geometry-rush-leaderboard-refresh");
  if (lbRefresh) {
    lbRefresh.addEventListener("click", () => {
      loadLeaderboardForGame("geometry-rush", "geometry-rush-leaderboard");
    });
  }

  if (geometryRushMessageHandler) {
    window.removeEventListener("message", geometryRushMessageHandler);
  }
  geometryRushMessageHandler = (event) => {
    if (!event.data || event.data.type !== "geometry-rush-gameover") return;
    const iframe = document.getElementById("geometry-rush-iframe");
    if (!iframe || event.source !== iframe.contentWindow) return;

    const score = Number(event.data.score) || 0;
    const scoreEl = document.getElementById("geometry-rush-score");
    if (scoreEl) scoreEl.textContent = String(score);

    handleGeometryRushGameOver(score);
  };
  window.addEventListener("message", geometryRushMessageHandler);

  if (geometryRushState && geometryRushState.inWager) {
    if (wagerBtn) wagerBtn.style.display = "none";
    if (geometryRushState.serverSeedHash) {
      const pfEl = document.getElementById("geometry-rush-provably-fair");
      if (pfEl) {
        pfEl.style.display = "block";
        pfEl.innerHTML = renderProvablyFairBadge(geometryRushState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(geometryRushState.serverSeedHash, geometryRushState.serverSeed, geometryRushState.matchId);
      }
    }
  }
}

function updateGeometryRushCashUI() {
  const entry = getCurrentCashEntry();
  const total = entry * 2;
  const fee = total * 0.15;
  const payout = total - fee;

  const cashLabel = document.getElementById("geometry-rush-cash-label");
  if (cashLabel) {
    cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  }
  const cashPayout = document.getElementById("geometry-rush-cash-payout");
  if (cashPayout) {
    cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  }
  const cashUp = document.getElementById("geometry-rush-cash-up");
  const cashDown = document.getElementById("geometry-rush-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleGeometryRushWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }

  const canPlay = await checkBanBeforeGame('geometry_rush');
  if (!canPlay) return;

  const btn = document.getElementById("geometry-rush-wager");
  if (!btn) return;

  const cashEntry = getCurrentCashEntry();

  const now = Date.now();
  const last = lastWagerAtByGame["geometry-rush"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    const remaining = Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000);
    alert(`Please wait ${remaining}s before starting another Geometry Rush tournament.`);
    return;
  }

  if (geometryRushState && geometryRushState.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }

  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";

  try {
    const match = await createCashMatchForGame("geometry-rush", cashEntry);
    if (!match) {
      throw new Error("Could not create cash match.");
    }
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";

    lastWagerAtByGame["geometry-rush"] = now;

    geometryRushState = geometryRushState || {};
    geometryRushState.inWager = true;
    geometryRushState.matchId = match.id;
    geometryRushState.playerSlot = slot;
    geometryRushState.gameOverReported = false;
    geometryRushState.cashEntry = cashEntry;
    geometryRushState.provablyFairId = match.provablyFairId || null;
    geometryRushState.serverSeedHash = match.serverSeedHash || null;
    geometryRushState.serverSeed = match.serverSeed || null;

    await loadCurrentUser();

    // Force a fresh run for this wager (clears any practice-mode state) and
    // seed the game with the shared match id so both players in this wager
    // face the exact same obstacle/orb sequence — pure skill decides the winner.
    const iframe = document.getElementById("geometry-rush-iframe");
    if (iframe) {
      iframe.src = `games/geometry-rush/index.html?seed=${encodeURIComponent(match.id)}`;
    }

    const scoreEl = document.getElementById("geometry-rush-score");
    if (scoreEl) scoreEl.textContent = "0";

    const resultEl = document.getElementById("geometry-rush-wager-result");
    if (resultEl) {
      resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Click START inside the game — your score at the first crash is submitted.`;
    }

    const pfEl = document.getElementById("geometry-rush-provably-fair");
    if (pfEl && geometryRushState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(geometryRushState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(geometryRushState.serverSeedHash, null, geometryRushState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(geometryRushState && geometryRushState.inWager)) {
      btn.disabled = false;
    }
  }
}

async function handleGeometryRushGameOver(score) {
  if (
    !supabaseClient ||
    !currentUser ||
    !geometryRushState?.inWager ||
    !geometryRushState.matchId ||
    !geometryRushState.playerSlot ||
    geometryRushState.gameOverReported
  ) {
    return;
  }

  geometryRushState.gameOverReported = true;

  const cashEntry = geometryRushState.cashEntry;

  try {
    await submitMatchScore(geometryRushState.matchId, geometryRushState.playerSlot, score);
    const resultEl = document.getElementById("geometry-rush-wager-result");
    if (resultEl) {
      resultEl.textContent = `$${cashEntry.toFixed(2)} cash run finished. Score: ${score}. Awaiting other player...`;
    }

    if (geometryRushState.provablyFairId) {
      await ProvablyFair.revealGame(geometryRushState.provablyFairId);
      const pfEl = document.getElementById("geometry-rush-provably-fair");
      if (pfEl && geometryRushState.serverSeedHash && geometryRushState.serverSeed) {
        pfEl.innerHTML = renderProvablyFairBadge(geometryRushState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(geometryRushState.serverSeedHash, geometryRushState.serverSeed, geometryRushState.matchId);
      }
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to submit wager score.");
  } finally {
    geometryRushState.inWager = false;
    geometryRushState.matchId = null;
    geometryRushState.playerSlot = null;
    geometryRushState.cashEntry = null;

    const btn = document.getElementById("geometry-rush-wager");
    if (btn) {
      btn.disabled = false;
      btn.style.display = "";
    }
  }
}

function mountColorRush() {
  const root = document.getElementById("game-root");
  root.innerHTML = `
    <div class="color-rush-layout">
      <div class="color-rush-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="color-rush-score">0</div>

        <button class="btn btn-secondary" id="color-rush-wager">Start Match</button>

        <div id="color-rush-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="color-rush-cash-down">-</button>
            <span class="bet-label" id="color-rush-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="color-rush-cash-up">+</button>
          </div>
          <div class="small-text" id="color-rush-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>

      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Color Rush</h3>
          <button id="color-rush-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="color-rush-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>

      <div class="color-rush-frame-wrap">
        <iframe
          id="color-rush-iframe"
          src="games/color-rush/index.html"
          allow="autoplay"
        ></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Click Start Match for a fresh cash run, then click START inside the game and use Space / click / tap to switch your color to match each ring as you pass through it. One mismatch ends the run — your final score is shown and submitted.</div>
      <div class="small-text" id="color-rush-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="color-rush-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  const wagerBtn = document.getElementById("color-rush-wager");
  if (wagerBtn) {
    wagerBtn.addEventListener("click", handleColorRushWagerClick);
  }

  const cashDown = document.getElementById("color-rush-cash-down");
  const cashUp = document.getElementById("color-rush-cash-up");
  if (cashDown) cashDown.addEventListener("click", () => decreaseCashEntry());
  if (cashUp) cashUp.addEventListener("click", () => increaseCashEntry());

  updateColorRushCashUI();

  loadLeaderboardForGame("color-rush", "color-rush-leaderboard");
  const lbRefresh = document.getElementById("color-rush-leaderboard-refresh");
  if (lbRefresh) {
    lbRefresh.addEventListener("click", () => {
      loadLeaderboardForGame("color-rush", "color-rush-leaderboard");
    });
  }

  if (colorRushMessageHandler) {
    window.removeEventListener("message", colorRushMessageHandler);
  }
  colorRushMessageHandler = (event) => {
    if (!event.data || event.data.type !== "color-rush-gameover") return;
    const iframe = document.getElementById("color-rush-iframe");
    if (!iframe || event.source !== iframe.contentWindow) return;

    const score = Number(event.data.score) || 0;
    const scoreEl = document.getElementById("color-rush-score");
    if (scoreEl) scoreEl.textContent = String(score);

    handleColorRushGameOver(score);
  };
  window.addEventListener("message", colorRushMessageHandler);

  if (colorRushState && colorRushState.inWager) {
    if (wagerBtn) wagerBtn.style.display = "none";
    if (colorRushState.serverSeedHash) {
      const pfEl = document.getElementById("color-rush-provably-fair");
      if (pfEl) {
        pfEl.style.display = "block";
        pfEl.innerHTML = renderProvablyFairBadge(colorRushState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(colorRushState.serverSeedHash, colorRushState.serverSeed, colorRushState.matchId);
      }
    }
  }
}

function updateColorRushCashUI() {
  const entry = getCurrentCashEntry();
  const total = entry * 2;
  const fee = total * 0.15;
  const payout = total - fee;

  const cashLabel = document.getElementById("color-rush-cash-label");
  if (cashLabel) {
    cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  }
  const cashPayout = document.getElementById("color-rush-cash-payout");
  if (cashPayout) {
    cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  }
  const cashUp = document.getElementById("color-rush-cash-up");
  const cashDown = document.getElementById("color-rush-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleColorRushWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }

  const canPlay = await checkBanBeforeGame('color_rush');
  if (!canPlay) return;

  const btn = document.getElementById("color-rush-wager");
  if (!btn) return;

  const cashEntry = getCurrentCashEntry();

  const now = Date.now();
  const last = lastWagerAtByGame["color-rush"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    const remaining = Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000);
    alert(`Please wait ${remaining}s before starting another Color Rush tournament.`);
    return;
  }

  if (colorRushState && colorRushState.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }

  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";

  try {
    const match = await createCashMatchForGame("color-rush", cashEntry);
    if (!match) {
      throw new Error("Could not create cash match.");
    }
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";

    lastWagerAtByGame["color-rush"] = now;

    colorRushState = colorRushState || {};
    colorRushState.inWager = true;
    colorRushState.matchId = match.id;
    colorRushState.playerSlot = slot;
    colorRushState.gameOverReported = false;
    colorRushState.cashEntry = cashEntry;
    colorRushState.provablyFairId = match.provablyFairId || null;
    colorRushState.serverSeedHash = match.serverSeedHash || null;
    colorRushState.serverSeed = match.serverSeed || null;

    await loadCurrentUser();

    // Force a fresh run for this wager (clears any practice-mode state) and
    // seed the game with the shared match id so both players in this wager
    // face the exact same ring color/rotation sequence — pure skill decides
    // the winner.
    const iframe = document.getElementById("color-rush-iframe");
    if (iframe) {
      iframe.src = `games/color-rush/index.html?seed=${encodeURIComponent(match.id)}`;
    }

    const scoreEl = document.getElementById("color-rush-score");
    if (scoreEl) scoreEl.textContent = "0";

    const resultEl = document.getElementById("color-rush-wager-result");
    if (resultEl) {
      resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Click START inside the game — your score at the first mismatch is submitted.`;
    }

    const pfEl = document.getElementById("color-rush-provably-fair");
    if (pfEl && colorRushState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(colorRushState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(colorRushState.serverSeedHash, null, colorRushState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(colorRushState && colorRushState.inWager)) {
      btn.disabled = false;
    }
  }
}

async function handleColorRushGameOver(score) {
  if (
    !supabaseClient ||
    !currentUser ||
    !colorRushState?.inWager ||
    !colorRushState.matchId ||
    !colorRushState.playerSlot ||
    colorRushState.gameOverReported
  ) {
    return;
  }

  colorRushState.gameOverReported = true;

  const cashEntry = colorRushState.cashEntry;

  try {
    await submitMatchScore(colorRushState.matchId, colorRushState.playerSlot, score);
    const resultEl = document.getElementById("color-rush-wager-result");
    if (resultEl) {
      resultEl.textContent = `$${cashEntry.toFixed(2)} cash run finished. Score: ${score}. Awaiting other player...`;
    }

    if (colorRushState.provablyFairId) {
      await ProvablyFair.revealGame(colorRushState.provablyFairId);
      const pfEl = document.getElementById("color-rush-provably-fair");
      if (pfEl && colorRushState.serverSeedHash && colorRushState.serverSeed) {
        pfEl.innerHTML = renderProvablyFairBadge(colorRushState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(colorRushState.serverSeedHash, colorRushState.serverSeed, colorRushState.matchId);
      }
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to submit wager score.");
  } finally {
    colorRushState.inWager = false;
    colorRushState.matchId = null;
    colorRushState.playerSlot = null;
    colorRushState.cashEntry = null;

    const btn = document.getElementById("color-rush-wager");
    if (btn) {
      btn.disabled = false;
      btn.style.display = "";
    }
  }
}

function mountSpeedMinesweeper() {
  const root = document.getElementById("game-root");
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="speed-minesweeper-score">0</div>

        <button class="btn btn-secondary" id="speed-minesweeper-wager">Start Match</button>

        <div id="speed-minesweeper-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="speed-minesweeper-cash-down">-</button>
            <span class="bet-label" id="speed-minesweeper-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="speed-minesweeper-cash-up">+</button>
          </div>
          <div class="small-text" id="speed-minesweeper-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>

      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Speed Minesweeper</h3>
          <button id="speed-minesweeper-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="speed-minesweeper-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>

      <div class="speed-minesweeper-frame-wrap">
        <iframe
          id="speed-minesweeper-iframe"
          src="games/speed-minesweeper/index.html"
          allow="autoplay"
        ></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Click Start Match for a fresh cash run, then click START inside the game. Tap a cell to reveal, hold a cell (or toggle FLAG mode) to flag. Reveal quickly for bigger points — one mine ends the run and your score is submitted.</div>
      <div class="small-text" id="speed-minesweeper-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="speed-minesweeper-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  const wagerBtn = document.getElementById("speed-minesweeper-wager");
  if (wagerBtn) {
    wagerBtn.addEventListener("click", handleSpeedMinesweeperWagerClick);
  }

  const cashDown = document.getElementById("speed-minesweeper-cash-down");
  const cashUp = document.getElementById("speed-minesweeper-cash-up");
  if (cashDown) cashDown.addEventListener("click", () => decreaseCashEntry());
  if (cashUp) cashUp.addEventListener("click", () => increaseCashEntry());

  updateSpeedMinesweeperCashUI();

  loadLeaderboardForGame("speed-minesweeper", "speed-minesweeper-leaderboard");
  const lbRefresh = document.getElementById("speed-minesweeper-leaderboard-refresh");
  if (lbRefresh) {
    lbRefresh.addEventListener("click", () => {
      loadLeaderboardForGame("speed-minesweeper", "speed-minesweeper-leaderboard");
    });
  }

  if (speedMinesweeperMessageHandler) {
    window.removeEventListener("message", speedMinesweeperMessageHandler);
  }
  speedMinesweeperMessageHandler = (event) => {
    if (!event.data || event.data.type !== "speed-minesweeper-gameover") return;
    const iframe = document.getElementById("speed-minesweeper-iframe");
    if (!iframe || event.source !== iframe.contentWindow) return;

    const score = Number(event.data.score) || 0;
    const scoreEl = document.getElementById("speed-minesweeper-score");
    if (scoreEl) scoreEl.textContent = String(score);

    handleSpeedMinesweeperGameOver(score);
  };
  window.addEventListener("message", speedMinesweeperMessageHandler);

  if (speedMinesweeperState && speedMinesweeperState.inWager) {
    if (wagerBtn) wagerBtn.style.display = "none";
    if (speedMinesweeperState.serverSeedHash) {
      const pfEl = document.getElementById("speed-minesweeper-provably-fair");
      if (pfEl) {
        pfEl.style.display = "block";
        pfEl.innerHTML = renderProvablyFairBadge(speedMinesweeperState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(speedMinesweeperState.serverSeedHash, speedMinesweeperState.serverSeed, speedMinesweeperState.matchId);
      }
    }
  }
}

function updateSpeedMinesweeperCashUI() {
  const entry = getCurrentCashEntry();
  const total = entry * 2;
  const fee = total * 0.15;
  const payout = total - fee;

  const cashLabel = document.getElementById("speed-minesweeper-cash-label");
  if (cashLabel) {
    cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  }
  const cashPayout = document.getElementById("speed-minesweeper-cash-payout");
  if (cashPayout) {
    cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  }
  const cashUp = document.getElementById("speed-minesweeper-cash-up");
  const cashDown = document.getElementById("speed-minesweeper-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleSpeedMinesweeperWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }

  const canPlay = await checkBanBeforeGame('speed_minesweeper');
  if (!canPlay) return;

  const btn = document.getElementById("speed-minesweeper-wager");
  if (!btn) return;

  const cashEntry = getCurrentCashEntry();

  const now = Date.now();
  const last = lastWagerAtByGame["speed-minesweeper"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    const remaining = Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000);
    alert(`Please wait ${remaining}s before starting another Speed Minesweeper tournament.`);
    return;
  }

  if (speedMinesweeperState && speedMinesweeperState.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }

  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";

  try {
    const match = await createCashMatchForGame("speed-minesweeper", cashEntry);
    if (!match) {
      throw new Error("Could not create cash match.");
    }
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";

    lastWagerAtByGame["speed-minesweeper"] = now;

    speedMinesweeperState = speedMinesweeperState || {};
    speedMinesweeperState.inWager = true;
    speedMinesweeperState.matchId = match.id;
    speedMinesweeperState.playerSlot = slot;
    speedMinesweeperState.gameOverReported = false;
    speedMinesweeperState.cashEntry = cashEntry;
    speedMinesweeperState.provablyFairId = match.provablyFairId || null;
    speedMinesweeperState.serverSeedHash = match.serverSeedHash || null;
    speedMinesweeperState.serverSeed = match.serverSeed || null;

    await loadCurrentUser();

    // Seed the game with the shared match id so both players in this wager
    // face the exact same mine layout — pure skill decides the winner.
    const iframe = document.getElementById("speed-minesweeper-iframe");
    if (iframe) {
      iframe.src = `games/speed-minesweeper/index.html?seed=${encodeURIComponent(match.id)}`;
    }

    const scoreEl = document.getElementById("speed-minesweeper-score");
    if (scoreEl) scoreEl.textContent = "0";

    const resultEl = document.getElementById("speed-minesweeper-wager-result");
    if (resultEl) {
      resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Click START inside the game — your score when the run ends is submitted.`;
    }

    const pfEl = document.getElementById("speed-minesweeper-provably-fair");
    if (pfEl && speedMinesweeperState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(speedMinesweeperState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(speedMinesweeperState.serverSeedHash, null, speedMinesweeperState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(speedMinesweeperState && speedMinesweeperState.inWager)) {
      btn.disabled = false;
    }
  }
}

async function handleSpeedMinesweeperGameOver(score) {
  if (
    !supabaseClient ||
    !currentUser ||
    !speedMinesweeperState?.inWager ||
    !speedMinesweeperState.matchId ||
    !speedMinesweeperState.playerSlot ||
    speedMinesweeperState.gameOverReported
  ) {
    return;
  }

  speedMinesweeperState.gameOverReported = true;

  const cashEntry = speedMinesweeperState.cashEntry;

  try {
    await submitMatchScore(speedMinesweeperState.matchId, speedMinesweeperState.playerSlot, score);
    const resultEl = document.getElementById("speed-minesweeper-wager-result");
    if (resultEl) {
      resultEl.textContent = `$${cashEntry.toFixed(2)} cash run finished. Score: ${score}. Awaiting other player...`;
    }

    if (speedMinesweeperState.provablyFairId) {
      await ProvablyFair.revealGame(speedMinesweeperState.provablyFairId);
      const pfEl = document.getElementById("speed-minesweeper-provably-fair");
      if (pfEl && speedMinesweeperState.serverSeedHash && speedMinesweeperState.serverSeed) {
        pfEl.innerHTML = renderProvablyFairBadge(speedMinesweeperState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(speedMinesweeperState.serverSeedHash, speedMinesweeperState.serverSeed, speedMinesweeperState.matchId);
      }
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to submit wager score.");
  } finally {
    speedMinesweeperState.inWager = false;
    speedMinesweeperState.matchId = null;
    speedMinesweeperState.playerSlot = null;
    speedMinesweeperState.cashEntry = null;

    const btn = document.getElementById("speed-minesweeper-wager");
    if (btn) {
      btn.disabled = false;
      btn.style.display = "";
    }
  }
}

function mountProGolf() {
  const root = document.getElementById("game-root");
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this round</div>
        <div class="chicken-score" id="pro-golf-score">0</div>

        <button class="btn btn-secondary" id="pro-golf-wager">Start Match</button>

        <div id="pro-golf-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="pro-golf-cash-down">-</button>
            <span class="bet-label" id="pro-golf-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="pro-golf-cash-up">+</button>
          </div>
          <div class="small-text" id="pro-golf-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>

      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Pro Golf</h3>
          <button id="pro-golf-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="pro-golf-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>

      <div class="pro-golf-frame-wrap">
        <iframe
          id="pro-golf-iframe"
          title="Pro Golf 3D"
          src="games/golf-3d/dist/index.html?v=6${proGolfState?.inWager ? `&seed=${encodeURIComponent(proGolfState.matchId)}` : ""}"
          allow="autoplay"
        ></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Play one seeded hole — both tournament players get the identical par 3, 4, or 5. Pull down on the ball to charge power, drag left or right to aim, release to shoot. Drag elsewhere to rotate the camera, tap the map to enlarge it. Each shot earns the % of remaining distance it covers, plus a finish bonus versus par.</div>
      <div class="small-text" id="pro-golf-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="pro-golf-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  const wagerBtn = document.getElementById("pro-golf-wager");
  if (wagerBtn) {
    wagerBtn.addEventListener("click", handleProGolfWagerClick);
  }

  const cashDown = document.getElementById("pro-golf-cash-down");
  const cashUp = document.getElementById("pro-golf-cash-up");
  if (cashDown) cashDown.addEventListener("click", () => decreaseCashEntry());
  if (cashUp) cashUp.addEventListener("click", () => increaseCashEntry());

  updateProGolfCashUI();

  loadLeaderboardForGame("pro-golf", "pro-golf-leaderboard");
  const lbRefresh = document.getElementById("pro-golf-leaderboard-refresh");
  if (lbRefresh) {
    lbRefresh.addEventListener("click", () => {
      loadLeaderboardForGame("pro-golf", "pro-golf-leaderboard");
    });
  }

  if (proGolfMessageHandler) {
    window.removeEventListener("message", proGolfMessageHandler);
  }
  let completedPaidRound = false;
  let completionPromise = Promise.resolve();
  proGolfMessageHandler = async (event) => {
    if (!event.data || !['pro-golf-gameover', 'pro-golf-progress', 'pro-golf-continue'].includes(event.data.type)) return;
    const iframe = document.getElementById("pro-golf-iframe");
    // file:// pages report an opaque "null" origin, so only verify the sender window.
    if (!iframe || event.source !== iframe.contentWindow) return;
    if (proGolfState?.inWager && event.data.seed !== String(proGolfState.matchId)) return;
    if (event.data.type === 'pro-golf-continue') {
      await completionPromise;
      await exitGameFullscreen();
      stopAllGames();
      currentGameId = null;
      currentView = 'hub';
      hubPanel = completedPaidRound ? 'results' : 'games';
      render();
      window.scrollTo(0, 0);
      return;
    }

    const score = event.data.score;
    if (!Number.isSafeInteger(score) || score < 0 || score > 21300) return;
    const scoreEl = document.getElementById("pro-golf-score");
    if (scoreEl) scoreEl.textContent = String(score);

    if (event.data.type === "pro-golf-progress") {
      handleProGolfProgress(score);
    } else {
      completedPaidRound = Boolean(proGolfState?.inWager);
      completionPromise = handleProGolfGameOver(score);
    }
  };
  window.addEventListener("message", proGolfMessageHandler);

  if (proGolfState && proGolfState.inWager) {
    if (wagerBtn) wagerBtn.style.display = "none";
    if (proGolfState.serverSeedHash) {
      const pfEl = document.getElementById("pro-golf-provably-fair");
      if (pfEl) {
        pfEl.style.display = "block";
        pfEl.innerHTML = renderProvablyFairBadge(proGolfState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(proGolfState.serverSeedHash, proGolfState.serverSeed, proGolfState.matchId);
      }
    }
  }
}

function updateProGolfCashUI() {
  const entry = getCurrentCashEntry();
  const total = entry * 2;
  const fee = total * 0.15;
  const payout = total - fee;

  const cashLabel = document.getElementById("pro-golf-cash-label");
  if (cashLabel) {
    cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  }
  const cashPayout = document.getElementById("pro-golf-cash-payout");
  if (cashPayout) {
    cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  }
  const cashUp = document.getElementById("pro-golf-cash-up");
  const cashDown = document.getElementById("pro-golf-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleProGolfWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }

  const canPlay = await checkBanBeforeGame('pro_golf');
  if (!canPlay) return;

  const btn = document.getElementById("pro-golf-wager");
  if (!btn) return;

  const cashEntry = getCurrentCashEntry();

  const now = Date.now();
  const last = lastWagerAtByGame["pro-golf"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    const remaining = Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000);
    alert(`Please wait ${remaining}s before starting another Pro Golf tournament.`);
    return;
  }

  if (proGolfState && proGolfState.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament round. Finish it before starting another.");
    return;
  }

  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";

  try {
    const match = await createCashMatchForGame("pro-golf", cashEntry);
    if (!match) {
      throw new Error("Could not create cash match.");
    }
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";

    lastWagerAtByGame["pro-golf"] = now;

    proGolfState = proGolfState || {};
    proGolfState.inWager = true;
    proGolfState.matchId = match.id;
    proGolfState.playerSlot = slot;
    proGolfState.gameOverReported = false;
    proGolfState.cashEntry = cashEntry;
    proGolfState.matchStartedAt = matchPlayerStartedAt(match, slot) || new Date().toISOString();
    proGolfState.provablyFairId = match.provablyFairId || null;
    proGolfState.serverSeedHash = match.serverSeedHash || null;
    proGolfState.serverSeed = match.serverSeed || null;

    await loadCurrentUser();

    // Seed the course with the shared match id so both players in this
    // wager get the identical 3 holes, hazards and wind.
    const iframe = document.getElementById("pro-golf-iframe");
    if (iframe) {
      iframe.src = `games/golf-3d/dist/index.html?seed=${encodeURIComponent(match.id)}`;
    }

    const scoreEl = document.getElementById("pro-golf-score");
    if (scoreEl) scoreEl.textContent = "0";

    const resultEl = document.getElementById("pro-golf-wager-result");
    if (resultEl) {
      resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Click TEE OFF inside the game — your total after 3 holes is submitted.`;
    }

    const pfEl = document.getElementById("pro-golf-provably-fair");
    if (pfEl && proGolfState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(proGolfState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(proGolfState.serverSeedHash, null, proGolfState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(proGolfState && proGolfState.inWager)) {
      btn.disabled = false;
    }
  }
}

async function handleProGolfProgress(score) {
  if (
    !supabaseClient ||
    !currentUser ||
    !proGolfState?.inWager ||
    !proGolfState.matchId ||
    !proGolfState.playerSlot
  ) {
    return;
  }
  try {
    await submitMatchScore(proGolfState.matchId, proGolfState.playerSlot, score, false);
  } catch (err) {
    console.error("Failed to submit live score", err);
  }
}

async function handleProGolfGameOver(score) {
  if (
    !supabaseClient ||
    !currentUser ||
    !proGolfState?.inWager ||
    !proGolfState.matchId ||
    !proGolfState.playerSlot ||
    proGolfState.gameOverReported
  ) {
    return;
  }

  proGolfState.gameOverReported = true;

  const cashEntry = proGolfState.cashEntry;

  try {
    await submitMatchScore(proGolfState.matchId, proGolfState.playerSlot, score);
    const resultEl = document.getElementById("pro-golf-wager-result");
    if (resultEl) {
      resultEl.textContent = `$${cashEntry.toFixed(2)} cash round finished. Score: ${score}. Awaiting other player...`;
    }

    if (proGolfState.provablyFairId) {
      await ProvablyFair.revealGame(proGolfState.provablyFairId);
      const pfEl = document.getElementById("pro-golf-provably-fair");
      if (pfEl && proGolfState.serverSeedHash && proGolfState.serverSeed) {
        pfEl.innerHTML = renderProvablyFairBadge(proGolfState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(proGolfState.serverSeedHash, proGolfState.serverSeed, proGolfState.matchId);
      }
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to submit wager score.");
  } finally {
    proGolfState.inWager = false;
    proGolfState.matchId = null;
    proGolfState.playerSlot = null;
    proGolfState.cashEntry = null;
    proGolfState.matchStartedAt = null;

    const btn = document.getElementById("pro-golf-wager");
    if (btn) {
      btn.disabled = false;
      btn.style.display = "";
    }
  }
}

function finishPrimeShotAfterContinue() {
  if (primeShotContinuePending) return;
  primeShotContinuePending = true;
  const wasPaid = Boolean(primeShotState?.matchId);
  void Promise.resolve(primeShotFinalSubmit).finally(() => {
    exitGameFullscreen();
    stopAllGames();
    currentView = 'hub';
    currentGameId = null;
    if (wasPaid) hubPanel = 'results';
    render();
    primeShotFinalSubmit = null;
    primeShotContinuePending = false;
  });
}

function mountPrimeShot() {
  const root = document.getElementById("game-root");
  const practiceSeed = crypto.randomUUID();
  const gameUrl = primeShotState?.inWager && primeShotState.matchId
    ? `games/prime-shot/index.html?arcade=1&v=9&seed=${encodeURIComponent(primeShotState.matchId)}`
    : `games/prime-shot/index.html?arcade=1&v=9&seed=${encodeURIComponent(practiceSeed)}`;
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="prime-shot-score">0</div>
        <button class="btn btn-secondary" id="prime-shot-wager">Start Match</button>
        <div id="prime-shot-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="prime-shot-cash-down">-</button>
            <span class="bet-label" id="prime-shot-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="prime-shot-cash-up">+</button>
          </div>
          <div class="small-text" id="prime-shot-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>
      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Prime Shot</h3>
          <button id="prime-shot-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="prime-shot-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>
      <div class="pro-golf-frame-wrap prime-shot-frame-wrap">
        <iframe id="prime-shot-iframe" title="Prime Shot" src="${gameUrl}" allow="autoplay"></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Score as many baskets as possible in 90 seconds. Swipe up to charge the shot meter and release in the green for a perfect swish; yellow releases can rim or bank in for fewer points. Quick and streaked makes earn bonuses.</div>
      <div class="small-text" id="prime-shot-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="prime-shot-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  document.getElementById("prime-shot-wager")?.addEventListener("click", handlePrimeShotWagerClick);
  document.getElementById("prime-shot-cash-down")?.addEventListener("click", () => decreaseCashEntry());
  document.getElementById("prime-shot-cash-up")?.addEventListener("click", () => increaseCashEntry());
  updatePrimeShotCashUI();
  loadLeaderboardForGame("prime-shot", "prime-shot-leaderboard");
  document.getElementById("prime-shot-leaderboard-refresh")?.addEventListener("click", () => {
    loadLeaderboardForGame("prime-shot", "prime-shot-leaderboard");
  });

  if (primeShotMessageHandler) window.removeEventListener("message", primeShotMessageHandler);
  primeShotMessageHandler = async (event) => {
    const iframe = document.getElementById("prime-shot-iframe");
    if (!iframe || event.source !== iframe.contentWindow || !event.data) return;
    if (primeShotState?.inWager && event.data.seed && event.data.seed !== String(primeShotState.matchId)) return;
    if (event.data.type === 'prime-shot-started') {
      if (primeShotState?.inWager) primeShotState.matchStartedAt = new Date().toISOString();
    } else if (event.data.type === 'prime-shot-progress') {
      const score = Number(event.data.score);
      if (Number.isSafeInteger(score) && score >= 0 && score <= 10000) {
        const scoreEl = document.getElementById("prime-shot-score");
        if (scoreEl) scoreEl.textContent = String(score);
        void handlePrimeShotProgress(score);
      }
    } else if (event.data.type === 'prime-shot-gameover') {
      const score = Number(event.data.score);
      if (!Number.isSafeInteger(score) || score < 0 || score > 10000) return;
      const scoreEl = document.getElementById("prime-shot-score");
      if (scoreEl) scoreEl.textContent = String(score);
      if (primeShotState) primeShotState.latestScore = score;
      document.getElementById('play-toolbar')?.remove();
      if (primeShotState?.inWager) {
        primeShotFinalSubmit = submitTimedOutMatch('Time expired. Your final Prime Shot score was submitted.', score, false);
      }
    } else if (event.data.type === 'prime-shot-continue') {
      finishPrimeShotAfterContinue();
    }
  };
  window.addEventListener("message", primeShotMessageHandler);

  if (primeShotState?.inWager) {
    document.getElementById("prime-shot-wager")?.style.setProperty('display', 'none');
    document.getElementById("prime-shot-cash-controls")?.style.setProperty('display', 'none');
    const pfEl = document.getElementById("prime-shot-provably-fair");
    if (pfEl && primeShotState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(primeShotState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(primeShotState.serverSeedHash, primeShotState.serverSeed, primeShotState.matchId);
    }
  }
}

function updatePrimeShotCashUI() {
  const entry = getCurrentCashEntry();
  const payout = entry * 2 * 0.85;
  const cashLabel = document.getElementById("prime-shot-cash-label");
  const cashPayout = document.getElementById("prime-shot-cash-payout");
  if (cashLabel) cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  if (cashPayout) cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  const cashUp = document.getElementById("prime-shot-cash-up");
  const cashDown = document.getElementById("prime-shot-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handlePrimeShotWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }
  const canPlay = await checkBanBeforeGame('prime_shot');
  if (!canPlay) return;
  const btn = document.getElementById("prime-shot-wager");
  if (!btn) return;
  const cashEntry = getCurrentCashEntry();
  const now = Date.now();
  const last = lastWagerAtByGame["prime-shot"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    alert(`Please wait ${Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000)}s before starting another Prime Shot tournament.`);
    return;
  }
  if (primeShotState?.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }
  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";
  try {
    const match = await createCashMatchForGame("prime-shot", cashEntry);
    if (!match) throw new Error("Could not create cash match.");
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";
    lastWagerAtByGame["prime-shot"] = now;
    primeShotState = primeShotState || {};
    Object.assign(primeShotState, {
      inWager: true,
      matchId: match.id,
      playerSlot: slot,
      gameOverReported: false,
      latestScore: 0,
      cashEntry,
      matchStartedAt: matchPlayerStartedAt(match, slot) || new Date().toISOString(),
      provablyFairId: match.provablyFairId || null,
      serverSeedHash: match.serverSeedHash || null,
      serverSeed: match.serverSeed || null,
    });
    await loadCurrentUser();
    const iframe = document.getElementById("prime-shot-iframe");
    if (iframe) iframe.src = `games/prime-shot/index.html?arcade=1&v=9&seed=${encodeURIComponent(match.id)}`;
    const scoreEl = document.getElementById("prime-shot-score");
    if (scoreEl) scoreEl.textContent = "0";
    const resultEl = document.getElementById("prime-shot-wager-result");
    if (resultEl) resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Both players get the same seeded shot layout.`;
    const pfEl = document.getElementById("prime-shot-provably-fair");
    if (pfEl && primeShotState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(primeShotState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(primeShotState.serverSeedHash, null, primeShotState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(primeShotState && primeShotState.inWager)) btn.disabled = false;
  }
}

async function handlePrimeShotProgress(score) {
  if (!supabaseClient || !currentUser || !primeShotState?.inWager || !primeShotState.matchId || !primeShotState.playerSlot) return;
  primeShotState.latestScore = score;
  try {
    await submitMatchScore(primeShotState.matchId, primeShotState.playerSlot, score, false);
  } catch (err) {
    console.error("Failed to submit live score", err);
  }
}

function finishKillTheBirdAfterContinue() {
  if (killTheBirdContinuePending) return;
  killTheBirdContinuePending = true;
  const wasPaid = Boolean(killTheBirdState?.matchId);
  void Promise.resolve(killTheBirdFinalSubmit).finally(() => {
    exitGameFullscreen();
    stopAllGames();
    currentView = 'hub';
    currentGameId = null;
    if (wasPaid) hubPanel = 'results';
    render();
    killTheBirdFinalSubmit = null;
    killTheBirdContinuePending = false;
  });
}

function mountKillTheBird() {
  const root = document.getElementById("game-root");
  const practiceSeed = crypto.randomUUID();
  const gameUrl = killTheBirdState?.inWager && killTheBirdState.matchId
    ? `games/kill-the-bird/index.html?arcade=1&v=5&seed=${encodeURIComponent(killTheBirdState.matchId)}`
    : `games/kill-the-bird/index.html?arcade=1&v=5&seed=${encodeURIComponent(practiceSeed)}`;
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="kill-the-bird-score">0</div>
        <button class="btn btn-secondary" id="kill-the-bird-wager">Start Match</button>
        <div id="kill-the-bird-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="kill-the-bird-cash-down">-</button>
            <span class="bet-label" id="kill-the-bird-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="kill-the-bird-cash-up">+</button>
          </div>
          <div class="small-text" id="kill-the-bird-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>
      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Marsh Hunt</h3>
          <button id="kill-the-bird-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="kill-the-bird-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>
      <div class="pro-golf-frame-wrap kill-the-bird-frame-wrap">
        <iframe id="kill-the-bird-iframe" title="Marsh Hunt" src="${gameUrl}" allow="autoplay"></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Pick off birds across the marsh for 90 seconds. Tap targets to shoot; far birds and bonus targets are worth more.</div>
      <div class="small-text" id="kill-the-bird-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="kill-the-bird-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>`;

  document.getElementById("kill-the-bird-wager")?.addEventListener("click", handleKillTheBirdWagerClick);
  document.getElementById("kill-the-bird-cash-down")?.addEventListener("click", () => decreaseCashEntry());
  document.getElementById("kill-the-bird-cash-up")?.addEventListener("click", () => increaseCashEntry());
  updateKillTheBirdCashUI();
  loadLeaderboardForGame("kill-the-bird", "kill-the-bird-leaderboard");
  document.getElementById("kill-the-bird-leaderboard-refresh")?.addEventListener("click", () => {
    loadLeaderboardForGame("kill-the-bird", "kill-the-bird-leaderboard");
  });

  if (killTheBirdMessageHandler) window.removeEventListener("message", killTheBirdMessageHandler);
  killTheBirdMessageHandler = async (event) => {
    const iframe = document.getElementById("kill-the-bird-iframe");
    if (!iframe || event.source !== iframe.contentWindow || !event.data) return;
    if (killTheBirdState?.inWager && event.data.seed && event.data.seed !== String(killTheBirdState.matchId)) return;
    if (event.data.type === 'kill-the-bird-started') {
      if (killTheBirdState?.inWager) killTheBirdState.matchStartedAt = new Date().toISOString();
    } else if (event.data.type === 'kill-the-bird-progress') {
      const score = Number(event.data.score);
      if (Number.isSafeInteger(score) && score >= 0 && score <= 10000) {
        const scoreEl = document.getElementById("kill-the-bird-score");
        if (scoreEl) scoreEl.textContent = String(score);
        void handleKillTheBirdProgress(score);
      }
    } else if (event.data.type === 'kill-the-bird-gameover') {
      const score = Number(event.data.score);
      if (!Number.isSafeInteger(score) || score < 0 || score > 10000) return;
      const scoreEl = document.getElementById("kill-the-bird-score");
      if (scoreEl) scoreEl.textContent = String(score);
      if (killTheBirdState) killTheBirdState.latestScore = score;
      document.getElementById('play-toolbar')?.remove();
      if (killTheBirdState?.inWager) {
        killTheBirdFinalSubmit = submitTimedOutMatch('Time expired. Your final Marsh Hunt score was submitted.', score, false);
      }
    } else if (event.data.type === 'kill-the-bird-continue') {
      finishKillTheBirdAfterContinue();
    }
  };
  window.addEventListener("message", killTheBirdMessageHandler);

  if (killTheBirdState?.inWager) {
    document.getElementById("kill-the-bird-wager")?.style.setProperty('display', 'none');
    document.getElementById("kill-the-bird-cash-controls")?.style.setProperty('display', 'none');
    const pfEl = document.getElementById("kill-the-bird-provably-fair");
    if (pfEl && killTheBirdState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(killTheBirdState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(killTheBirdState.serverSeedHash, killTheBirdState.serverSeed, killTheBirdState.matchId);
    }
  }
}

function updateKillTheBirdCashUI() {
  const entry = getCurrentCashEntry();
  const payout = entry * 2 * 0.85;
  const cashLabel = document.getElementById("kill-the-bird-cash-label");
  const cashPayout = document.getElementById("kill-the-bird-cash-payout");
  if (cashLabel) cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  if (cashPayout) cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  const cashUp = document.getElementById("kill-the-bird-cash-up");
  const cashDown = document.getElementById("kill-the-bird-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleKillTheBirdWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }
  const canPlay = await checkBanBeforeGame('kill_the_bird');
  if (!canPlay) return;
  const btn = document.getElementById("kill-the-bird-wager");
  if (!btn) return;
  const cashEntry = getCurrentCashEntry();
  const now = Date.now();
  const last = lastWagerAtByGame["kill-the-bird"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    alert(`Please wait ${Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000)}s before starting another Kill the Bird tournament.`);
    return;
  }
  if (killTheBirdState?.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }
  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";
  try {
    const match = await createCashMatchForGame("kill-the-bird", cashEntry);
    if (!match) throw new Error("Could not create cash match.");
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";
    lastWagerAtByGame["kill-the-bird"] = now;
    killTheBirdState = killTheBirdState || {};
    Object.assign(killTheBirdState, {
      inWager: true,
      matchId: match.id,
      playerSlot: slot,
      gameOverReported: false,
      latestScore: 0,
      cashEntry,
      matchStartedAt: matchPlayerStartedAt(match, slot) || new Date().toISOString(),
      provablyFairId: match.provablyFairId || null,
      serverSeedHash: match.serverSeedHash || null,
      serverSeed: match.serverSeed || null,
    });
    await loadCurrentUser();
    const iframe = document.getElementById("kill-the-bird-iframe");
    if (iframe) iframe.src = `games/kill-the-bird/index.html?arcade=1&v=5&seed=${encodeURIComponent(match.id)}`;
    const scoreEl = document.getElementById("kill-the-bird-score");
    if (scoreEl) scoreEl.textContent = "0";
    const resultEl = document.getElementById("kill-the-bird-wager-result");
    if (resultEl) resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Both players get the same seeded bird and bonus target order.`;
    const pfEl = document.getElementById("kill-the-bird-provably-fair");
    if (pfEl && killTheBirdState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(killTheBirdState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(killTheBirdState.serverSeedHash, null, killTheBirdState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !killTheBirdState?.inWager) btn.disabled = false;
  }
}

async function handleKillTheBirdProgress(score) {
  if (!supabaseClient || !currentUser || !killTheBirdState?.inWager || !killTheBirdState.matchId || !killTheBirdState.playerSlot) return;
  killTheBirdState.latestScore = score;
  try {
    await submitMatchScore(killTheBirdState.matchId, killTheBirdState.playerSlot, score, false);
  } catch (err) {
    console.error("Failed to submit live score", err);
  }
}

function finishPaperGlideAfterContinue() {
  if (paperGlideContinuePending) return;
  paperGlideContinuePending = true;
  const wasPaid = Boolean(paperGlideState?.matchId);
  void Promise.resolve(paperGlideFinalSubmit).finally(() => {
    exitGameFullscreen();
    stopAllGames();
    currentView = 'hub';
    currentGameId = null;
    if (wasPaid) hubPanel = 'results';
    render();
    paperGlideFinalSubmit = null;
    paperGlideContinuePending = false;
  });
}

function mountPaperGlide() {
  const root = document.getElementById("game-root");
  const practiceSeed = crypto.randomUUID();
  const gameUrl = paperGlideState?.inWager && paperGlideState.matchId
    ? `games/paper-glide/index.html?arcade=1&v=1&seed=${encodeURIComponent(paperGlideState.matchId)}`
    : `games/paper-glide/index.html?arcade=1&v=1&seed=${encodeURIComponent(practiceSeed)}`;
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="paper-glide-score">0</div>
        <button class="btn btn-secondary" id="paper-glide-wager">Start Match</button>
        <div id="paper-glide-cash-controls">
          <div class="bet-row">
            <button class="bet-btn" id="paper-glide-cash-down">-</button>
            <span class="bet-label" id="paper-glide-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="paper-glide-cash-up">+</button>
          </div>
          <div class="small-text" id="paper-glide-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
        <div class="small-text" style="display:flex; justify-content:space-between; align-items:center; margin-top:0.4rem;">
          <span>Top runs</span>
          <button id="paper-glide-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="paper-glide-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>
      <div class="pro-golf-frame-wrap kill-the-bird-frame-wrap">
        <iframe id="paper-glide-iframe" title="Paper Glide" src="${gameUrl}" allow="autoplay"></iframe>
      </div>
      <div class="small-text" id="paper-glide-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="paper-glide-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;
  document.getElementById("paper-glide-wager")?.addEventListener("click", handlePaperGlideWagerClick);
  document.getElementById("paper-glide-cash-down")?.addEventListener("click", () => decreaseCashEntry());
  document.getElementById("paper-glide-cash-up")?.addEventListener("click", () => increaseCashEntry());
  updatePaperGlideCashUI();
  loadLeaderboardForGame("paper-glide", "paper-glide-leaderboard");
  document.getElementById("paper-glide-leaderboard-refresh")?.addEventListener("click", () => {
    loadLeaderboardForGame("paper-glide", "paper-glide-leaderboard");
  });

  if (paperGlideMessageHandler) window.removeEventListener("message", paperGlideMessageHandler);
  paperGlideMessageHandler = async (event) => {
    const iframe = document.getElementById("paper-glide-iframe");
    if (!iframe || event.source !== iframe.contentWindow || !event.data) return;
    if (paperGlideState?.inWager && event.data.seed && event.data.seed !== String(paperGlideState.matchId)) return;
    if (event.data.type === 'paper-glide-started') {
      if (paperGlideState?.inWager) paperGlideState.matchStartedAt = new Date().toISOString();
    } else if (event.data.type === 'paper-glide-progress') {
      const score = Number(event.data.score);
      if (Number.isSafeInteger(score) && score >= 0 && score <= 100000) {
        const scoreEl = document.getElementById("paper-glide-score");
        if (scoreEl) scoreEl.textContent = String(score);
        void handlePaperGlideProgress(score);
      }
    } else if (event.data.type === 'paper-glide-gameover') {
      const score = Number(event.data.score);
      if (!Number.isSafeInteger(score) || score < 0 || score > 100000) return;
      const scoreEl = document.getElementById("paper-glide-score");
      if (scoreEl) scoreEl.textContent = String(score);
      if (paperGlideState) paperGlideState.latestScore = score;
      document.getElementById('play-toolbar')?.remove();
      if (paperGlideState?.inWager) {
        paperGlideFinalSubmit = submitTimedOutMatch('Time expired. Your best Paper Glide flight was submitted.', score, false);
      }
    } else if (event.data.type === 'paper-glide-continue') {
      finishPaperGlideAfterContinue();
    }
  };
  window.addEventListener("message", paperGlideMessageHandler);

  if (paperGlideState?.inWager) {
    document.getElementById("paper-glide-wager")?.style.setProperty('display', 'none');
    document.getElementById("paper-glide-cash-controls")?.style.setProperty('display', 'none');
    const pfEl = document.getElementById("paper-glide-provably-fair");
    if (pfEl && paperGlideState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(paperGlideState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(paperGlideState.serverSeedHash, paperGlideState.serverSeed, paperGlideState.matchId);
    }
  }
}

function updatePaperGlideCashUI() {
  const entry = getCurrentCashEntry();
  const payout = entry * 2 * 0.85;
  const cashLabel = document.getElementById("paper-glide-cash-label");
  const cashPayout = document.getElementById("paper-glide-cash-payout");
  if (cashLabel) cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  if (cashPayout) cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  const cashUp = document.getElementById("paper-glide-cash-up");
  const cashDown = document.getElementById("paper-glide-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handlePaperGlideWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }
  const canPlay = await checkBanBeforeGame('paper_glide');
  if (!canPlay) return;
  const btn = document.getElementById("paper-glide-wager");
  if (!btn) return;
  const cashEntry = getCurrentCashEntry();
  const now = Date.now();
  const last = lastWagerAtByGame["paper-glide"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    alert(`Please wait ${Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000)}s before starting another Paper Glide tournament.`);
    return;
  }
  if (paperGlideState?.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }
  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";
  try {
    const match = await createCashMatchForGame("paper-glide", cashEntry);
    if (!match) throw new Error("Could not create cash match.");
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";
    lastWagerAtByGame["paper-glide"] = now;
    paperGlideState = paperGlideState || {};
    Object.assign(paperGlideState, {
      inWager: true,
      matchId: match.id,
      playerSlot: slot,
      gameOverReported: false,
      latestScore: 0,
      cashEntry,
      matchStartedAt: matchPlayerStartedAt(match, slot) || new Date().toISOString(),
      provablyFairId: match.provablyFairId || null,
      serverSeedHash: match.serverSeedHash || null,
      serverSeed: match.serverSeed || null,
    });
    await loadCurrentUser();
    const iframe = document.getElementById("paper-glide-iframe");
    if (iframe) iframe.src = `games/paper-glide/index.html?arcade=1&v=1&seed=${encodeURIComponent(match.id)}`;
    const scoreEl = document.getElementById("paper-glide-score");
    if (scoreEl) scoreEl.textContent = "0";
    const resultEl = document.getElementById("paper-glide-wager-result");
    if (resultEl) resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). One throw each — both pilots get identical wind, rings and hazards.`;
    const pfEl = document.getElementById("paper-glide-provably-fair");
    if (pfEl && paperGlideState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(paperGlideState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(paperGlideState.serverSeedHash, null, paperGlideState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !paperGlideState?.inWager) btn.disabled = false;
  }
}

async function handlePaperGlideProgress(score) {
  if (!supabaseClient || !currentUser || !paperGlideState?.inWager || !paperGlideState.matchId || !paperGlideState.playerSlot) return;
  paperGlideState.latestScore = score;
  try {
    await submitMatchScore(paperGlideState.matchId, paperGlideState.playerSlot, score, false);
  } catch (err) {
    console.error("Failed to submit live score", err);
  }
}

function finishMidnightBowlingAfterContinue() {
  if (midnightBowlingContinuePending) return;
  midnightBowlingContinuePending = true;
  const wasPaid = Boolean(midnightBowlingState?.matchId);
  void Promise.resolve(midnightBowlingFinalSubmit).finally(() => {
    exitGameFullscreen();
    stopAllGames();
    currentView = 'hub';
    currentGameId = null;
    if (wasPaid) hubPanel = 'results';
    render();
    midnightBowlingFinalSubmit = null;
    midnightBowlingContinuePending = false;
  });
}

function mountMidnightBowling() {
  const root = document.getElementById("game-root");
  const practiceSeed = crypto.randomUUID();
  const gameUrl = midnightBowlingState?.inWager && midnightBowlingState.matchId
    ? `games/midnight-bowling/index.html?arcade=1&v=11&seed=${encodeURIComponent(midnightBowlingState.matchId)}`
    : `games/midnight-bowling/index.html?arcade=1&v=11&seed=${encodeURIComponent(practiceSeed)}`;
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="midnight-bowling-score">0</div>
        <button class="btn btn-secondary" id="midnight-bowling-wager">Start Match</button>
        <div id="midnight-bowling-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="midnight-bowling-cash-down">-</button>
            <span class="bet-label" id="midnight-bowling-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="midnight-bowling-cash-up">+</button>
          </div>
          <div class="small-text" id="midnight-bowling-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>
      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Midnight Bowling</h3>
          <button id="midnight-bowling-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="midnight-bowling-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>
      <div class="pro-golf-frame-wrap midnight-bowling-frame-wrap">
        <iframe id="midnight-bowling-iframe" title="Midnight Bowling" src="${gameUrl}" allow="autoplay"></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Bowl seeded racks for 90 seconds. Swipe up to throw; pocket hits, strikes, and streaks earn more points.</div>
      <div class="small-text" id="midnight-bowling-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="midnight-bowling-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  document.getElementById("midnight-bowling-wager")?.addEventListener("click", handleMidnightBowlingWagerClick);
  document.getElementById("midnight-bowling-cash-down")?.addEventListener("click", () => decreaseCashEntry());
  document.getElementById("midnight-bowling-cash-up")?.addEventListener("click", () => increaseCashEntry());
  updateMidnightBowlingCashUI();
  loadLeaderboardForGame("midnight-bowling", "midnight-bowling-leaderboard");
  document.getElementById("midnight-bowling-leaderboard-refresh")?.addEventListener("click", () => {
    loadLeaderboardForGame("midnight-bowling", "midnight-bowling-leaderboard");
  });

  if (midnightBowlingMessageHandler) window.removeEventListener("message", midnightBowlingMessageHandler);
  midnightBowlingMessageHandler = async (event) => {
    const iframe = document.getElementById("midnight-bowling-iframe");
    if (!iframe || event.source !== iframe.contentWindow || !event.data) return;
    if (midnightBowlingState?.inWager && event.data.seed && event.data.seed !== String(midnightBowlingState.matchId)) return;
    if (event.data.type === 'midnight-bowling-started') {
      if (midnightBowlingState?.inWager) midnightBowlingState.matchStartedAt = new Date().toISOString();
    } else if (event.data.type === 'midnight-bowling-progress') {
      const score = Number(event.data.score);
      if (Number.isSafeInteger(score) && score >= 0 && score <= 50000) {
        const scoreEl = document.getElementById("midnight-bowling-score");
        if (scoreEl) scoreEl.textContent = String(score);
        void handleMidnightBowlingProgress(score);
      }
    } else if (event.data.type === 'midnight-bowling-gameover') {
      const score = Number(event.data.score);
      if (!Number.isSafeInteger(score) || score < 0 || score > 50000) return;
      const scoreEl = document.getElementById("midnight-bowling-score");
      if (scoreEl) scoreEl.textContent = String(score);
      if (midnightBowlingState) midnightBowlingState.latestScore = score;
      document.getElementById('play-toolbar')?.remove();
      if (midnightBowlingState?.inWager) {
        midnightBowlingFinalSubmit = submitTimedOutMatch('Time expired. Your final Midnight Bowling score was submitted.', score, false);
      }
    } else if (event.data.type === 'midnight-bowling-continue') {
      finishMidnightBowlingAfterContinue();
    }
  };
  window.addEventListener("message", midnightBowlingMessageHandler);

  if (midnightBowlingState?.inWager) {
    document.getElementById("midnight-bowling-wager")?.style.setProperty('display', 'none');
    document.getElementById("midnight-bowling-cash-controls")?.style.setProperty('display', 'none');
    const pfEl = document.getElementById("midnight-bowling-provably-fair");
    if (pfEl && midnightBowlingState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(midnightBowlingState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(midnightBowlingState.serverSeedHash, midnightBowlingState.serverSeed, midnightBowlingState.matchId);
    }
  }
}

function updateMidnightBowlingCashUI() {
  const entry = getCurrentCashEntry();
  const payout = entry * 2 * 0.85;
  const cashLabel = document.getElementById("midnight-bowling-cash-label");
  const cashPayout = document.getElementById("midnight-bowling-cash-payout");
  if (cashLabel) cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  if (cashPayout) cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  const cashUp = document.getElementById("midnight-bowling-cash-up");
  const cashDown = document.getElementById("midnight-bowling-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleMidnightBowlingWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }
  const canPlay = await checkBanBeforeGame('midnight_bowling');
  if (!canPlay) return;
  const btn = document.getElementById("midnight-bowling-wager");
  if (!btn) return;
  const cashEntry = getCurrentCashEntry();
  const now = Date.now();
  const last = lastWagerAtByGame["midnight-bowling"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    alert(`Please wait ${Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000)}s before starting another Midnight Bowling tournament.`);
    return;
  }
  if (midnightBowlingState?.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }
  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";
  try {
    const match = await createCashMatchForGame("midnight-bowling", cashEntry);
    if (!match) throw new Error("Could not create cash match.");
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";
    lastWagerAtByGame["midnight-bowling"] = now;
    midnightBowlingState = midnightBowlingState || {};
    Object.assign(midnightBowlingState, {
      inWager: true,
      matchId: match.id,
      playerSlot: slot,
      gameOverReported: false,
      latestScore: 0,
      cashEntry,
      matchStartedAt: matchPlayerStartedAt(match, slot) || new Date().toISOString(),
      provablyFairId: match.provablyFairId || null,
      serverSeedHash: match.serverSeedHash || null,
      serverSeed: match.serverSeed || null,
    });
    await loadCurrentUser();
    const iframe = document.getElementById("midnight-bowling-iframe");
    if (iframe) iframe.src = `games/midnight-bowling/index.html?arcade=1&v=11&seed=${encodeURIComponent(match.id)}`;
    const scoreEl = document.getElementById("midnight-bowling-score");
    if (scoreEl) scoreEl.textContent = "0";
    const resultEl = document.getElementById("midnight-bowling-wager-result");
    if (resultEl) resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Both players get the same seeded pin layouts.`;
    const pfEl = document.getElementById("midnight-bowling-provably-fair");
    if (pfEl && midnightBowlingState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(midnightBowlingState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(midnightBowlingState.serverSeedHash, null, midnightBowlingState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(midnightBowlingState && midnightBowlingState.inWager)) btn.disabled = false;
  }
}

async function handleMidnightBowlingProgress(score) {
  if (!supabaseClient || !currentUser || !midnightBowlingState?.inWager || !midnightBowlingState.matchId || !midnightBowlingState.playerSlot) return;
  midnightBowlingState.latestScore = score;
  try {
    await submitMatchScore(midnightBowlingState.matchId, midnightBowlingState.playerSlot, score, false);
  } catch (err) {
    console.error("Failed to submit live score", err);
  }
}

function finishVelocityRunAfterContinue() {
  if (velocityRunContinuePending) return;
  velocityRunContinuePending = true;
  const wasPaid = Boolean(velocityRunState?.matchId);
  void Promise.resolve(velocityRunFinalSubmit).finally(() => {
    exitGameFullscreen();
    stopAllGames();
    currentView = 'hub';
    currentGameId = null;
    if (wasPaid) hubPanel = 'results';
    render();
    velocityRunFinalSubmit = null;
    velocityRunContinuePending = false;
  });
}

function mountVelocityRun() {
  const root = document.getElementById("game-root");
  const practiceSeed = crypto.randomUUID();
  const gameUrl = velocityRunState?.inWager && velocityRunState.matchId
    ? `games/velocity-run/railrunner/index.html?arcade=1&v=18&district=neon&seed=${encodeURIComponent(velocityRunState.matchId)}`
    : `games/velocity-run/railrunner/index.html?arcade=1&v=18&district=neon&seed=${encodeURIComponent(practiceSeed)}`;
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Live score</div>
        <div class="chicken-score" id="velocity-run-score">0</div>
        <button class="btn btn-secondary" id="velocity-run-wager">Start Match</button>
        <div id="velocity-run-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="velocity-run-cash-down">-</button>
            <span class="bet-label" id="velocity-run-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="velocity-run-cash-up">+</button>
          </div>
          <div class="small-text" id="velocity-run-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>
      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Metro Rush</h3>
          <button id="velocity-run-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="velocity-run-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>
      <div class="pro-golf-frame-wrap velocity-run-frame-wrap">
        <iframe id="velocity-run-iframe" title="Metro Rush" src="${gameUrl}" allow="autoplay"></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Both runners get the same seeded course and pickups. Your score saves live; a crash or five scoreless minutes ends the attempt.</div>
      <div class="small-text" id="velocity-run-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="velocity-run-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>`;

  document.getElementById("velocity-run-wager")?.addEventListener("click", handleVelocityRunWagerClick);
  document.getElementById("velocity-run-cash-down")?.addEventListener("click", () => decreaseCashEntry());
  document.getElementById("velocity-run-cash-up")?.addEventListener("click", () => increaseCashEntry());
  updateVelocityRunCashUI();
  loadLeaderboardForGame("velocity-run", "velocity-run-leaderboard");
  document.getElementById("velocity-run-leaderboard-refresh")?.addEventListener("click", () => {
    loadLeaderboardForGame("velocity-run", "velocity-run-leaderboard");
  });

  if (velocityRunMessageHandler) window.removeEventListener("message", velocityRunMessageHandler);
  velocityRunMessageHandler = async (event) => {
    const iframe = document.getElementById("velocity-run-iframe");
    if (!iframe || event.source !== iframe.contentWindow || !event.data) return;
    if (velocityRunState?.inWager && event.data.seed && event.data.seed !== String(velocityRunState.matchId)) return;
    if (event.data.type === 'velocity-run-started') {
      if (velocityRunState?.inWager) { velocityRunState.matchStartedAt = new Date().toISOString(); velocityRunState.lastScoreAt = Date.now(); }
    } else if (event.data.type === 'velocity-run-progress') {
      const score = Number(event.data.score);
      if (Number.isSafeInteger(score) && score >= 0 && score <= 5000000) {
        const scoreEl = document.getElementById("velocity-run-score");
        if (scoreEl) scoreEl.textContent = String(score);
        if (velocityRunState && score !== velocityRunState.latestScore) velocityRunState.lastScoreAt = Date.now();
        void handleVelocityRunProgress(score);
      }
    } else if (event.data.type === 'velocity-run-gameover') {
      const score = Number(event.data.score);
      if (!Number.isSafeInteger(score) || score < 0 || score > 5000000) return;
      const scoreEl = document.getElementById("velocity-run-score");
      if (scoreEl) scoreEl.textContent = String(score);
      if (velocityRunState) { velocityRunState.latestScore = score; velocityRunState.lastScoreAt = Date.now(); }
      document.getElementById('play-toolbar')?.remove();
      if (velocityRunState?.inWager) velocityRunFinalSubmit = submitTimedOutMatch('Run complete. Your final Metro Rush score was submitted.', score, false);
    } else if (event.data.type === 'velocity-run-continue') {
      finishVelocityRunAfterContinue();
    }
  };
  window.addEventListener("message", velocityRunMessageHandler);

  if (velocityRunState?.inWager) {
    document.getElementById("velocity-run-wager")?.style.setProperty('display', 'none');
    document.getElementById("velocity-run-cash-controls")?.style.setProperty('display', 'none');
    const pfEl = document.getElementById("velocity-run-provably-fair");
    if (pfEl && velocityRunState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(velocityRunState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(velocityRunState.serverSeedHash, velocityRunState.serverSeed, velocityRunState.matchId);
    }
  }
}

function updateVelocityRunCashUI() {
  const entry = getCurrentCashEntry();
  const payout = entry * 2 * 0.85;
  const cashLabel = document.getElementById("velocity-run-cash-label");
  const cashPayout = document.getElementById("velocity-run-cash-payout");
  if (cashLabel) cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  if (cashPayout) cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  const cashUp = document.getElementById("velocity-run-cash-up");
  const cashDown = document.getElementById("velocity-run-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleVelocityRunWagerClick() {
  if (!supabaseClient || !currentUser) { openAuthModal("login"); return; }
  if (!(await checkBanBeforeGame('velocity_run'))) return;
  const btn = document.getElementById("velocity-run-wager");
  if (!btn) return;
  const cashEntry = getCurrentCashEntry();
  const now = Date.now();
  const last = lastWagerAtByGame["velocity-run"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    alert(`Please wait ${Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000)}s before starting another Metro Rush match.`);
    return;
  }
  if (velocityRunState?.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }
  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }
  btn.disabled = true;
  btn.style.display = "none";
  try {
    const match = await createCashMatchForGame("velocity-run", cashEntry);
    if (!match) throw new Error("Could not create cash match.");
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";
    lastWagerAtByGame["velocity-run"] = now;
    velocityRunState = velocityRunState || {};
    Object.assign(velocityRunState, {
      inWager: true, matchId: match.id, playerSlot: slot, gameOverReported: false, latestScore: 0, lastScoreAt: Date.now(), cashEntry,
      matchStartedAt: matchPlayerStartedAt(match, slot) || new Date().toISOString(),
      provablyFairId: match.provablyFairId || null, serverSeedHash: match.serverSeedHash || null, serverSeed: match.serverSeed || null,
    });
    await loadCurrentUser();
    const iframe = document.getElementById("velocity-run-iframe");
    if (iframe) iframe.src = `games/velocity-run/railrunner/index.html?arcade=1&v=18&district=neon&seed=${encodeURIComponent(match.id)}`;
    const scoreEl = document.getElementById("velocity-run-score");
    if (scoreEl) scoreEl.textContent = "0";
    const resultEl = document.getElementById("velocity-run-wager-result");
    if (resultEl) resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Both players get the same seeded patrols and shield windows.`;
    const pfEl = document.getElementById("velocity-run-provably-fair");
    if (pfEl && velocityRunState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(velocityRunState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(velocityRunState.serverSeedHash, null, velocityRunState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(velocityRunState && velocityRunState.inWager)) btn.disabled = false;
  }
}

async function handleVelocityRunProgress(score) {
  if (!supabaseClient || !currentUser || !velocityRunState?.inWager || !velocityRunState.matchId || !velocityRunState.playerSlot) return;
  velocityRunState.latestScore = score;
  try { await submitMatchScore(velocityRunState.matchId, velocityRunState.playerSlot, score, false); }
  catch (err) { console.error("Failed to submit live score", err); }
}

function cancelRainlineReload() {
  if (rainlineReloadTimer) clearTimeout(rainlineReloadTimer);
  rainlineReloadTimer = null;
}

function restartRainlineBoot() {
  const iframe = document.getElementById('rainline-iframe');
  if (!iframe || !iframe.src.includes('/games/rainline/dist/index.html')) return;
  const gameUrl = iframe.src;
  clearRainlineBootWatchdog();
  cancelRainlineReload();
  iframe.dataset.lockedSrc = gameUrl;
  iframe.src = 'about:blank';
  rainlineReloadTimer = setTimeout(() => {
    rainlineReloadTimer = null;
    if (!document.body.contains(iframe)) return;
    iframe.src = gameUrl;
    delete iframe.dataset.lockedSrc;
    armRainlineBootWatchdog(iframe);
  }, 80);
}

function setRainlineLoading(message, retry = false) {
  const loading = document.getElementById('rainline-loading');
  if (!loading) return;
  loading.classList.add('active');
  loading.innerHTML = `
    <div class="rainline-loading-card">
      <div class="rainline-loading-title">STREET DRIFT</div>
      <div class="rainline-loading-bar"><span></span></div>
      <div class="rainline-loading-message">${escapeResultText(message)}</div>
      ${retry ? '<button type="button" class="btn btn-secondary" id="rainline-retry-load">Reload game</button>' : ''}
    </div>`;
  document.getElementById('rainline-retry-load')?.addEventListener('click', () => {
    rainlineBootAttempts = 0;
    restartRainlineBoot();
  });
}

function clearRainlineBootWatchdog() {
  if (rainlineBootTimer) clearTimeout(rainlineBootTimer);
  if (rainlineStatusTimer) clearInterval(rainlineStatusTimer);
  rainlineBootTimer = null;
  rainlineStatusTimer = null;
}

function armRainlineBootWatchdog(iframe) {
  clearRainlineBootWatchdog();
  if (!iframe || !iframe.src.includes('/games/rainline/dist/index.html')) return;
  rainlineReady = false;
  setRainlineLoading(rainlineBootAttempts > 0 ? 'Retrying the race load…' : 'Loading the track…');
  const expectedSrc = iframe.src;
  const stages = { html: 'Opening the game…', module: 'Starting the game…', interface: 'Preparing the game…', renderer: 'Starting the renderer…', world: 'Building the track…', model: 'Loading the car…', scene: 'Finishing the scene…' };
  rainlineStatusTimer = setInterval(() => {
    if (rainlineReady || !document.body.contains(iframe) || iframe.src !== expectedSrc) return;
    try {
      const status = iframe.contentWindow?.__rainlineBoot;
      if (!status) return;
      if (status.ready) {
        markRainlineReady();
        return;
      }
      if (status.error) {
        if (rainlineBootAttempts === 0) {
          rainlineBootAttempts++;
          setRainlineLoading('The race hit a loading error. Retrying…');
          restartRainlineBoot();
        } else setRainlineLoading('The game could not finish loading.', true);
        return;
      }
      if (stages[status.stage]) setRainlineLoading(stages[status.stage]);
    } catch (_) {}
  }, 250);
  rainlineBootTimer = setTimeout(() => {
    if (rainlineReady || !document.body.contains(iframe) || iframe.src !== expectedSrc) return;
    if (rainlineBootAttempts === 0) {
      rainlineBootAttempts++;
      setRainlineLoading('The race load stalled. Retrying…');
      restartRainlineBoot();
    } else setRainlineLoading('The game is taking too long to load.', true);
  }, 30000);
}

function markRainlineReady() {
  rainlineReady = true;
  rainlineBootAttempts = 0;
  clearRainlineBootWatchdog();
  document.getElementById('rainline-loading')?.classList.remove('active');
}

function finishRainlineAfterContinue() {
  if (rainlineContinuePending) return;
  rainlineContinuePending = true;
  const wasPaid = Boolean(rainlineState?.matchId);
  void Promise.resolve(rainlineFinalSubmit).finally(() => {
    exitGameFullscreen();
    stopAllGames();
    currentView = 'hub';
    currentGameId = null;
    if (wasPaid) hubPanel = 'results';
    render();
    rainlineFinalSubmit = null;
    rainlineContinuePending = false;
  });
}

function mountRainline() {
  const root = document.getElementById("game-root");
  clearRainlineBootWatchdog();
  cancelRainlineReload();
  rainlineBootAttempts = 0;
  rainlineReady = false;
  rainlineFinalSubmit = null;
  rainlineContinuePending = false;
  const practiceTrack = RAINLINE_TRACK_IDS[Math.floor(Math.random() * RAINLINE_TRACK_IDS.length)] || "city";
  const gameUrl = rainlineState?.inWager && rainlineState.matchId
    ? `games/rainline/dist/index.html?arcade=1&v=1&seed=${encodeURIComponent(rainlineState.matchId)}`
    : `games/rainline/dist/index.html?arcade=1&v=1&track=${encodeURIComponent(practiceTrack)}`;
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="rainline-score">0</div>

        <button class="btn btn-secondary" id="rainline-wager">Start Match</button>

        <div id="rainline-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="rainline-cash-down">-</button>
            <span class="bet-label" id="rainline-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="rainline-cash-up">+</button>
          </div>
          <div class="small-text" id="rainline-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>

      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Street Drift</h3>
          <button id="rainline-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="rainline-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>

      <div class="pro-golf-frame-wrap">
        <iframe
          id="rainline-iframe"
          title="Street Drift"
          src="${gameUrl}"
          allow="autoplay"
        ></iframe>
        <div id="rainline-loading" class="rainline-loading" aria-live="polite"></div>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Cross the finish line on the same seed-selected map as your opponent. You have up to 5 minutes; timeout submits your current drift score. Rotate your phone to landscape. Swipe the steering bar, hold Gas, swipe up for nitro or down for handbrake, and use Brake for normal slowing. Damage removes points and hard crashes lose the active drift.</div>
      <div class="small-text" id="rainline-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="rainline-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  const wagerBtn = document.getElementById("rainline-wager");
  if (wagerBtn) wagerBtn.addEventListener("click", handleRainlineWagerClick);
  document.getElementById("rainline-cash-down")?.addEventListener("click", () => decreaseCashEntry());
  document.getElementById("rainline-cash-up")?.addEventListener("click", () => increaseCashEntry());
  updateRainlineCashUI();
  loadLeaderboardForGame("rainline", "rainline-leaderboard");
  document.getElementById("rainline-leaderboard-refresh")?.addEventListener("click", () => {
    loadLeaderboardForGame("rainline", "rainline-leaderboard");
  });

  if (rainlineMessageHandler) window.removeEventListener("message", rainlineMessageHandler);
  rainlineMessageHandler = (event) => {
    if (!event.data || !['rainline-ready', 'rainline-error', 'rainline-boot', 'rainline-started', 'rainline-progress', 'rainline-gameover', 'rainline-continue'].includes(event.data.type)) return;
    const iframe = document.getElementById("rainline-iframe");
    if (!iframe || event.source !== iframe.contentWindow) return;
    if (event.data.type === 'rainline-ready') {
      markRainlineReady();
      return;
    }
    if (rainlineState?.inWager && event.data.seed !== String(rainlineState.matchId)) return;
    if (event.data.type === 'rainline-boot') {
      const stages = { interface: 'Preparing the game…', renderer: 'Starting the renderer…', world: 'Building the track…', model: 'Loading the car…', scene: 'Finishing the scene…' };
      setRainlineLoading(stages[event.data.stage] || 'Loading the track…');
      return;
    }
    if (event.data.type === 'rainline-error') {
      if (rainlineBootAttempts === 0) {
        rainlineBootAttempts++;
        setRainlineLoading('The race hit a loading error. Retrying…');
        restartRainlineBoot();
      } else setRainlineLoading('The game could not finish loading.', true);
      return;
    }
    if (event.data.type === 'rainline-continue') {
      finishRainlineAfterContinue();
      return;
    }
    if (event.data.type === 'rainline-started') {
      if (rainlineState?.inWager) rainlineState.matchStartedAt = new Date().toISOString();
      return;
    }
    const score = event.data.score;
    if (!Number.isSafeInteger(score) || score < 0 || score > 50000) return;
    const scoreEl = document.getElementById("rainline-score");
    if (scoreEl) scoreEl.textContent = String(score);
    handleRainlineProgress(score);
    if (event.data.type === 'rainline-gameover') {
      document.getElementById('play-toolbar')?.remove();
      if (rainlineState?.inWager) {
        const message = event.data.reason === 'timeout'
          ? 'Time expired. Your current drift score was submitted.'
          : 'Finished. Your total drift score was submitted.';
        rainlineFinalSubmit = submitTimedOutMatch(message, score, false);
      } else {
        const resultEl = document.getElementById("rainline-wager-result");
        if (resultEl) resultEl.textContent = `${event.data.reason === 'timeout' ? 'Time expired' : 'Finished'} · Final score ${score}.`;
      }
    }
  };
  window.addEventListener("message", rainlineMessageHandler);
  if (rainlineVisibilityHandler) document.removeEventListener('visibilitychange', rainlineVisibilityHandler);
  rainlineVisibilityHandler = () => {
    if (document.hidden) {
      rainlineHiddenAt = Date.now();
      return;
    }
    if (!rainlineReady && rainlineHiddenAt > 0 && Date.now() - rainlineHiddenAt > 1000) {
      setRainlineLoading('Reloading the paused race load…');
      restartRainlineBoot();
    }
  };
  document.addEventListener('visibilitychange', rainlineVisibilityHandler);

  if (rainlineState?.inWager) {
    if (wagerBtn) wagerBtn.style.display = "none";
    const pfEl = document.getElementById("rainline-provably-fair");
    if (pfEl && rainlineState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(rainlineState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(rainlineState.serverSeedHash, rainlineState.serverSeed, rainlineState.matchId);
    }
  }
}

function updateRainlineCashUI() {
  const entry = getCurrentCashEntry();
  const total = entry * 2;
  const payout = total - total * 0.15;
  const cashLabel = document.getElementById("rainline-cash-label");
  if (cashLabel) cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  const cashPayout = document.getElementById("rainline-cash-payout");
  if (cashPayout) cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  const cashUp = document.getElementById("rainline-cash-up");
  const cashDown = document.getElementById("rainline-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleRainlineWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }

  const canPlay = await checkBanBeforeGame('rainline');
  if (!canPlay) return;

  const btn = document.getElementById("rainline-wager");
  if (!btn) return;
  const cashEntry = getCurrentCashEntry();
  const now = Date.now();
  const last = lastWagerAtByGame["rainline"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    const remaining = Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000);
    alert(`Please wait ${remaining}s before starting another Street Drift tournament.`);
    return;
  }
  if (rainlineState?.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament round. Finish it before starting another.");
    return;
  }
  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";

  try {
    const match = await createCashMatchForGame("rainline", cashEntry);
    if (!match) throw new Error("Could not create cash match.");
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";
    lastWagerAtByGame["rainline"] = now;
    rainlineState = rainlineState || {};
    rainlineState.inWager = true;
    rainlineState.matchId = match.id;
    rainlineState.playerSlot = slot;
    rainlineState.gameOverReported = false;
    rainlineState.cashEntry = cashEntry;
    rainlineState.matchStartedAt = matchPlayerStartedAt(match, slot) || new Date().toISOString();
    rainlineState.provablyFairId = match.provablyFairId || null;
    rainlineState.serverSeedHash = match.serverSeedHash || null;
    rainlineState.serverSeed = match.serverSeed || null;
    await loadCurrentUser();
    const iframe = document.getElementById("rainline-iframe");
    if (iframe) {
      const gameUrl = new URL(`games/rainline/dist/index.html?arcade=1&v=1&seed=${encodeURIComponent(match.id)}`, window.location.href).href;
      iframe.dataset.lockedSrc = gameUrl;
      iframe.src = gameUrl;
      armRainlineBootWatchdog(iframe);
    }
    const scoreEl = document.getElementById("rainline-score");
    if (scoreEl) scoreEl.textContent = "0";
    const resultEl = document.getElementById("rainline-wager-result");
    if (resultEl) resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Same map as your opponent — highest drift score wins.`;
    const pfEl = document.getElementById("rainline-provably-fair");
    if (pfEl && rainlineState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(rainlineState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(rainlineState.serverSeedHash, null, rainlineState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !rainlineState?.inWager) btn.disabled = false;
  }
}

async function handleRainlineProgress(score) {
  if (!supabaseClient || !currentUser || !rainlineState?.inWager || !rainlineState.matchId || !rainlineState.playerSlot) return;
  try {
    await submitMatchScore(rainlineState.matchId, rainlineState.playerSlot, score, false);
  } catch (err) {
    console.error("Failed to submit live score", err);
  }
}

function stopAllGames() {
  if (flappyMessageHandler) {
    window.removeEventListener("message", flappyMessageHandler);
    flappyMessageHandler = null;
  }
  flappyState = null;

  if (speedDashAnimId) {
    cancelAnimationFrame(speedDashAnimId);
    speedDashAnimId = null;
  }
  if (speedDashSubscription) {
    speedDashSubscription.unsubscribe();
    speedDashSubscription = null;
  }
  speedDashState = null;

  if (window.AvoidGerms) {
    window.AvoidGerms.destroy();
  }
  germsState = null;

  if (nightShiftMessageHandler) {
    window.removeEventListener("message", nightShiftMessageHandler);
    nightShiftMessageHandler = null;
  }
  nightShiftState = null;

  if (geometryRushMessageHandler) {
    window.removeEventListener("message", geometryRushMessageHandler);
    geometryRushMessageHandler = null;
  }
  geometryRushState = null;

  if (colorRushMessageHandler) {
    window.removeEventListener("message", colorRushMessageHandler);
    colorRushMessageHandler = null;
  }
  colorRushState = null;

  if (speedMinesweeperMessageHandler) {
    window.removeEventListener("message", speedMinesweeperMessageHandler);
    speedMinesweeperMessageHandler = null;
  }
  speedMinesweeperState = null;

  if (proGolfMessageHandler) {
    window.removeEventListener("message", proGolfMessageHandler);
    proGolfMessageHandler = null;
  }
  proGolfState = null;

  if (primeShotMessageHandler) {
    window.removeEventListener("message", primeShotMessageHandler);
    primeShotMessageHandler = null;
  }
  primeShotFinalSubmit = null;
  primeShotContinuePending = false;
  primeShotState = null;

  if (killTheBirdMessageHandler) {
    window.removeEventListener("message", killTheBirdMessageHandler);
    killTheBirdMessageHandler = null;
  }
  killTheBirdFinalSubmit = null;
  killTheBirdContinuePending = false;
  killTheBirdState = null;

  if (paperGlideMessageHandler) {
    window.removeEventListener("message", paperGlideMessageHandler);
    paperGlideMessageHandler = null;
  }
  paperGlideFinalSubmit = null;
  paperGlideContinuePending = false;
  paperGlideState = null;

  if (midnightBowlingMessageHandler) {
    window.removeEventListener("message", midnightBowlingMessageHandler);
    midnightBowlingMessageHandler = null;
  }
  midnightBowlingFinalSubmit = null;
  midnightBowlingContinuePending = false;
  midnightBowlingState = null;

  if (velocityRunMessageHandler) {
    window.removeEventListener("message", velocityRunMessageHandler);
    velocityRunMessageHandler = null;
  }
  velocityRunFinalSubmit = null;
  velocityRunContinuePending = false;
  velocityRunState = null;

  if (rainlineMessageHandler) {
    window.removeEventListener("message", rainlineMessageHandler);
    rainlineMessageHandler = null;
  }
  if (rainlineVisibilityHandler) {
    document.removeEventListener('visibilitychange', rainlineVisibilityHandler);
    rainlineVisibilityHandler = null;
  }
  clearRainlineBootWatchdog();
  cancelRainlineReload();
  rainlineBootAttempts = 0;
  rainlineReady = false;
  rainlineHiddenAt = 0;
  rainlineFinalSubmit = null;
  rainlineContinuePending = false;
  rainlineState = null;
}

// --- Flappy Race (original canvas Flappy Bird clone, iframe-embedded) ---

function mountFlappyRace() {
  const root = document.getElementById("game-root");
  root.innerHTML = `
    <div class="germs-layout">
      <div class="germs-top">
        <div class="small-text">Score this run</div>
        <div class="chicken-score" id="flappy-score">0</div>

        <button class="btn btn-secondary" id="flappy-wager">Start Match</button>

        <div id="flappy-cash-controls">
          <div class="bet-controls">
            <button class="bet-btn" id="flappy-cash-down">-</button>
            <span class="bet-label" id="flappy-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="flappy-cash-up">+</button>
          </div>
          <div class="small-text" id="flappy-cash-payout" style="margin-top:0.15rem; min-height:1em;">Win: $1.70</div>
        </div>
      </div>

      <div class="card" data-leaderboard-card="true" style="margin-top:0.5rem; margin-bottom:0.75rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
          <h3 class="section-title" style="margin-bottom:0;">Top 5 - Flappy Race</h3>
          <button id="flappy-leaderboard-refresh" class="btn btn-secondary" style="padding:0.2rem 0.6rem;font-size:0.7rem;">Refresh</button>
        </div>
        <div id="flappy-leaderboard" class="small-text" style="margin-top:0.4rem; max-height:180px; overflow-y:auto;"></div>
      </div>

      <div class="flappy-frame-wrap">
        <iframe
          id="flappy-race-iframe"
          src="games/flappy-race/index.html"
          allow="autoplay"
        ></iframe>
      </div>
      <div class="small-text" style="margin-top:0.5rem;">Click Start Match for a fresh cash run, then click START inside the game and use Space / click / tap to flap between the pipes. One hit ends the run — your final score is shown and submitted.</div>
      <div class="small-text" id="flappy-wager-result" style="margin-top:0.25rem; min-height:1em;"></div>
      <div id="flappy-provably-fair" style="margin-top:0.5rem;display:none;"></div>
    </div>
  `;

  const wagerBtn = document.getElementById("flappy-wager");
  if (wagerBtn) {
    wagerBtn.addEventListener("click", handleFlappyWagerClick);
  }

  const cashDown = document.getElementById("flappy-cash-down");
  const cashUp = document.getElementById("flappy-cash-up");
  if (cashDown) cashDown.addEventListener("click", () => decreaseCashEntry());
  if (cashUp) cashUp.addEventListener("click", () => increaseCashEntry());

  updateFlappyCashUI();

  loadLeaderboardForGame("flappy-race", "flappy-leaderboard");
  const lbRefresh = document.getElementById("flappy-leaderboard-refresh");
  if (lbRefresh) {
    lbRefresh.addEventListener("click", () => {
      loadLeaderboardForGame("flappy-race", "flappy-leaderboard");
    });
  }

  if (flappyMessageHandler) {
    window.removeEventListener("message", flappyMessageHandler);
  }
  flappyMessageHandler = (event) => {
    if (!event.data || event.data.type !== "flappy-race-gameover") return;
    const iframe = document.getElementById("flappy-race-iframe");
    if (!iframe || event.source !== iframe.contentWindow) return;

    const score = Number(event.data.score) || 0;
    const scoreEl = document.getElementById("flappy-score");
    if (scoreEl) scoreEl.textContent = String(score);

    handleFlappyGameOver(score);
  };
  window.addEventListener("message", flappyMessageHandler);

  if (flappyState && flappyState.inWager) {
    if (wagerBtn) wagerBtn.style.display = "none";
    if (flappyState.serverSeedHash) {
      const pfEl = document.getElementById("flappy-provably-fair");
      if (pfEl) {
        pfEl.style.display = "block";
        pfEl.innerHTML = renderProvablyFairBadge(flappyState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(flappyState.serverSeedHash, flappyState.serverSeed, flappyState.matchId);
      }
    }
  }
}

function updateFlappyCashUI() {
  const entry = getCurrentCashEntry();
  const total = entry * 2;
  const fee = total * 0.15;
  const payout = total - fee;

  const cashLabel = document.getElementById("flappy-cash-label");
  if (cashLabel) {
    cashLabel.textContent = `Entry: $${entry.toFixed(2)}`;
  }
  const cashPayout = document.getElementById("flappy-cash-payout");
  if (cashPayout) {
    cashPayout.textContent = `Win: $${payout.toFixed(2)}`;
  }
  const cashUp = document.getElementById("flappy-cash-up");
  const cashDown = document.getElementById("flappy-cash-down");
  if (cashUp) cashUp.disabled = currentCashEntryIndex >= CASH_ENTRY_AMOUNTS.length - 1;
  if (cashDown) cashDown.disabled = currentCashEntryIndex <= 0;
}

async function handleFlappyWagerClick() {
  if (!supabaseClient || !currentUser) {
    openAuthModal("login");
    return;
  }

  const canPlay = await checkBanBeforeGame('flappy_race');
  if (!canPlay) return;

  const btn = document.getElementById("flappy-wager");
  if (!btn) return;

  const cashEntry = getCurrentCashEntry();

  const now = Date.now();
  const last = lastWagerAtByGame["flappy-race"] || 0;
  if (now - last < WAGER_COOLDOWN_MS) {
    const remaining = Math.ceil((WAGER_COOLDOWN_MS - (now - last)) / 1000);
    alert(`Please wait ${remaining}s before starting another Flappy Race tournament.`);
    return;
  }

  if (flappyState && flappyState.inWager) {
    btn.style.display = "none";
    alert("You already have an active tournament run. Finish it before starting another.");
    return;
  }

  if ((currentUser.cash_balance ?? 0) < cashEntry) {
    alert(`Not enough cash for a $${cashEntry.toFixed(2)} entry. Please deposit more.`);
    return;
  }

  btn.disabled = true;
  btn.style.display = "none";

  try {
    const match = await createCashMatchForGame("flappy-race", cashEntry);
    if (!match) {
      throw new Error("Could not create cash match.");
    }
    const slot = match.player2_id === currentUser.id ? "player2" : "player1";

    lastWagerAtByGame["flappy-race"] = now;

    flappyState = flappyState || {};
    flappyState.inWager = true;
    flappyState.matchId = match.id;
    flappyState.playerSlot = slot;
    flappyState.gameOverReported = false;
    flappyState.cashEntry = cashEntry;
    flappyState.score = 0;
    flappyState.provablyFairId = match.provablyFairId || null;
    flappyState.serverSeedHash = match.serverSeedHash || null;
    flappyState.serverSeed = match.serverSeed || null;

    await loadCurrentUser();

    // Force a fresh run for this wager and seed the game with the shared
    // match id so both players face the exact same pipe-gap sequence —
    // pure skill decides the winner.
    const iframe = document.getElementById("flappy-race-iframe");
    if (iframe) {
      iframe.src = `games/flappy-race/index.html?seed=${encodeURIComponent(match.id)}`;
    }

    const scoreEl = document.getElementById("flappy-score");
    if (scoreEl) scoreEl.textContent = "0";

    const resultEl = document.getElementById("flappy-wager-result");
    if (resultEl) {
      resultEl.textContent = `Match ${slot === "player2" ? "found" : "created"} ($${cashEntry.toFixed(2)} cash). Click START inside the game — your score at the first crash is submitted.`;
    }

    const pfEl = document.getElementById("flappy-provably-fair");
    if (pfEl && flappyState.serverSeedHash) {
      pfEl.style.display = "block";
      pfEl.innerHTML = renderProvablyFairBadge(flappyState.serverSeedHash, true);
      pfEl.onclick = () => window.showProvablyFairInfo(flappyState.serverSeedHash, null, flappyState.matchId);
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to start wager match.");
  } finally {
    if (btn && !(flappyState && flappyState.inWager)) {
      btn.disabled = false;
    }
  }
}

async function handleFlappyGameOver(score) {
  if (
    !supabaseClient ||
    !currentUser ||
    !flappyState?.inWager ||
    !flappyState.matchId ||
    !flappyState.playerSlot ||
    flappyState.gameOverReported
  ) {
    return;
  }

  flappyState.gameOverReported = true;
  flappyState.score = score;

  const cashEntry = flappyState.cashEntry;

  try {
    await submitMatchScore(flappyState.matchId, flappyState.playerSlot, score);
    const resultEl = document.getElementById("flappy-wager-result");
    if (resultEl) {
      resultEl.textContent = `$${cashEntry.toFixed(2)} cash run finished. Score: ${score}. Awaiting other player...`;
    }

    if (flappyState.provablyFairId) {
      await ProvablyFair.revealGame(flappyState.provablyFairId);
      const pfEl = document.getElementById("flappy-provably-fair");
      if (pfEl && flappyState.serverSeedHash && flappyState.serverSeed) {
        pfEl.innerHTML = renderProvablyFairBadge(flappyState.serverSeedHash, true);
        pfEl.onclick = () => window.showProvablyFairInfo(flappyState.serverSeedHash, flappyState.serverSeed, flappyState.matchId);
      }
    }
  } catch (err) {
    console.error(err);
    alert(err.message || "Failed to submit wager score.");
  } finally {
    flappyState.inWager = false;
    flappyState.matchId = null;
    flappyState.playerSlot = null;
    flappyState.cashEntry = null;

    const btn = document.getElementById("flappy-wager");
    if (btn) {
      btn.disabled = false;
      btn.style.display = "";
    }
  }
}

async function handleChangeEmailSubmit(event) {
  event.preventDefault();
  if (!supabaseClient || !currentUser) return;

  const form = event.target;
  const statusEl = document.getElementById("change-email-status");
  if (statusEl) statusEl.textContent = "";

  const currentPassword = form.current_password.value.trim();
  const newEmail = form.new_email.value.trim();
  if (!currentPassword || !newEmail) {
    if (statusEl) statusEl.textContent = "Enter your current password and a new email.";
    return;
  }

  try {
    const emailForLogin = currentUser.email;
    const { error: verifyError } = await supabaseClient.auth.signInWithPassword({
      email: emailForLogin,
      password: currentPassword,
    });
    if (verifyError) throw verifyError;

    const { error: authError } = await supabaseClient.auth.updateUser({ email: newEmail });
    if (authError) throw authError;

    const { data, error: profileError } = await supabaseClient
      .from("profiles")
      .update({
        email: newEmail,
      })
      .eq("id", currentUser.id)
      .select("email")
      .single();
    if (profileError) throw profileError;

    currentUser.email = data?.email || newEmail;
    render();
    form.current_password.value = "";
    if (statusEl) statusEl.textContent = "Email updated. Check your inbox if confirmation is required.";
  } catch (err) {
    console.error(err);
    if (statusEl) statusEl.textContent = err.message || "Failed to update email.";
  }
}

async function handleChangePasswordSubmit(event) {
  event.preventDefault();
  if (!supabaseClient || !currentUser) return;

  const form = event.target;
  const statusEl = document.getElementById("change-password-status");
  if (statusEl) statusEl.textContent = "";

  const currentPassword = form.current_password.value.trim();
  const newPassword = form.new_password.value.trim();
  const confirmPassword = form.confirm_password.value.trim();
  if (!currentPassword || !newPassword || !confirmPassword) {
    if (statusEl) statusEl.textContent = "Enter your current password, a new password, and confirm it.";
    return;
  }

  if (newPassword !== confirmPassword) {
    if (statusEl) statusEl.textContent = "Passwords do not match.";
    return;
  }

  try {
    const emailForLogin = currentUser.email;
    const { error: verifyError } = await supabaseClient.auth.signInWithPassword({
      email: emailForLogin,
      password: currentPassword,
    });
    if (verifyError) throw verifyError;

    const { error: authError } = await supabaseClient.auth.updateUser({ password: newPassword });
    if (authError) throw authError;

    render();
    form.current_password.value = "";
    form.new_password.value = "";
    form.confirm_password.value = "";
    if (statusEl) statusEl.textContent = "Password updated.";
  } catch (err) {
    console.error(err);
    if (statusEl) statusEl.textContent = err.message || "Failed to update password.";
  }
}

async function handleSignup(event) {
  event.preventDefault();
  const form = event.target;
  const errorEl = document.getElementById("auth-error");
  errorEl.textContent = "";

  const email = form.email.value.trim();
  const password = form.password.value.trim();
  const usernameRaw = form.username.value.trim();
  const username = usernameRaw.toLowerCase();

  if (!email || !password || !username) {
    errorEl.textContent = "Please fill in all sign up fields.";
    return;
  }

  try {
    // 1) Check username availability via profiles table.
    const { data: existing, error: checkError } = await supabaseClient
      .from("profiles")
      .select("id")
      .eq("username", username)
      .maybeSingle();

    if (checkError && checkError.code !== "PGRST116") {
      throw checkError;
    }

    if (existing) {
      errorEl.textContent = "Username is already taken.";
      return;
    }

    // 2) Sign up user
    const { data, error } = await supabaseClient.auth.signUp({
      email,
      password,
    });

    if (error) throw error;

    const user = data.user;
    if (!user) {
      errorEl.textContent = "Check your email to confirm your account.";
      return;
    }

    // 3) Create profile row with starting coins (also store email for username login)
    const { error: insertError } = await supabaseClient.from("profiles").insert({
      id: user.id,
      username,
      email,
    });

    if (insertError) throw insertError;
    try {
      await supabaseClient.rpc('rpc_grant_signup_bonus');
    } catch (bonusError) {
      console.warn('Signup bonus is unavailable', bonusError);
    }

    await loadCurrentUser();
    closeAuthModal();
  } catch (err) {
    console.error(err);
    errorEl.textContent = err.message || "Sign up failed.";
  }
}

async function handleLogin(event) {
  event.preventDefault();
  const form = event.target;
  const errorEl = document.getElementById("auth-error");
  errorEl.textContent = "";

  const identifier = form.email.value.trim();
  const password = form.password.value.trim();

  if (!identifier || !password) {
    errorEl.textContent = "Please enter email/username and password.";
    return;
  }

  try {
    let emailToUse = identifier;

    // If identifier does not look like an email, treat it as a username and
    // resolve the corresponding email from the profiles table.
    if (!identifier.includes("@")) {
      const usernameKey = identifier.toLowerCase();
      const { data: profile, error: profileError } = await supabaseClient
        .from("profiles")
        .select("email")
        .eq("username", usernameKey)
        .maybeSingle();

      if (profileError && profileError.code !== "PGRST116") {
        throw profileError;
      }

      if (!profile || !profile.email) {
        errorEl.textContent = "No account found for that username.";
        return;
      }

      emailToUse = profile.email;
    }

    const { error } = await supabaseClient.auth.signInWithPassword({
      email: emailToUse,
      password,
    });

    if (error) throw error;

    await loadCurrentUser();
    closeAuthModal();
  } catch (err) {
    console.error(err);
    errorEl.textContent = err.message || "Login failed.";
  }
}

async function handleLogout() {
  if (!supabaseClient) return;
  await supabaseClient.auth.signOut();
  currentUser = null;
  render();
}

async function loadCurrentUser(renderUI = true) {
  if (!supabaseClient) {
    if (renderUI) render();
    return;
  }

  const {
    data: { session },
  } = await supabaseClient.auth.getSession();

  if (!session?.user) {
    currentUser = null;
    if (renderUI) render();
    return;
  }

  const { data: profile, error } = await supabaseClient
    .from("profiles")
    .select("id, username, email, coin_balance, cash_balance, kyc_status, last_daily_at")
    .eq("id", session.user.id)
    .single();

  if (error) {
    console.error(error);
    currentUser = null;
  } else {
    currentUser = profile;
  }

  // While actively inside a game (e.g. right after starting a wager), avoid
  // a full re-render: it tears down and rebuilds the entire game screen,
  // which kicks the browser out of fullscreen and reloads/restarts any
  // embedded game iframe. Just refresh the visible balance text instead.
  if (!renderUI || (currentView === "game" && currentUser)) {
    updateBalanceDisplay();
  } else {
    render();
  }
}

function getSpinInfo(user) {
  const last = user.last_daily_at ? new Date(user.last_daily_at).getTime() : null;
  const now = Date.now();

  if (!last || now - last >= SPIN_COOLDOWN_MS) {
    return { ready: true, remainingMs: 0, formattedRemaining: "0h 0m" };
  }

  const remainingMs = SPIN_COOLDOWN_MS - (now - last);
  const formattedRemaining = formatDuration(remainingMs);
  return { ready: false, remainingMs, formattedRemaining };
}

function formatDuration(ms) {
  const totalSeconds = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}h ${minutes}m`;
}

// Builds a 25-slot arrangement from SPIN_WHEEL_PRIZE_GROUPS using a
// largest-remainder / fair round-robin scheduler: at each position we pick
// whichever prize group is furthest behind its ideal cumulative share so
// far. This interleaves ALL groups simultaneously (rather than placing one
// group fully before the next), producing a uniformly spread pattern around
// the whole wheel with no clumping.
function buildSpinWheelSlots() {
  const groups = SPIN_WHEEL_PRIZE_GROUPS.map((g) => ({ group: g, used: 0 }));
  const total = groups.reduce((sum, g) => sum + g.group.count, 0);
  const slots = [];

  for (let i = 0; i < total; i++) {
    let best = null;
    let bestScore = -Infinity;
    for (const entry of groups) {
      const idealCumulative = ((i + 1) * entry.group.count) / total;
      const score = idealCumulative - entry.used;
      if (score > bestScore) {
        bestScore = score;
        best = entry;
      }
    }
    best.used += 1;
    slots.push(best.group);
  }

  return slots;
}

function openSpinWheelModal() {
  if (!supabaseClient || !currentUser) return;

  const spinInfo = getSpinInfo(currentUser);
  if (!spinInfo.ready) {
    alert(`Next free spin in ${spinInfo.formattedRemaining}.`);
    return;
  }

  const existing = document.getElementById("spin-wheel-modal-overlay");
  if (existing) existing.remove();

  const slots = buildSpinWheelSlots();
  const sliceDeg = 360 / slots.length;

  const gradientStops = slots
    .map((g, i) => `${g.color} ${(i * sliceDeg).toFixed(4)}deg ${((i + 1) * sliceDeg).toFixed(4)}deg`)
    .join(", ");

  const dividerLayer = `repeating-conic-gradient(from 0deg, rgba(15,23,42,0.55) 0deg 1.1deg, transparent 1.1deg ${sliceDeg}deg)`;

  const labelsHtml = slots
    .map((g, i) => {
      const centerAngle = i * sliceDeg + sliceDeg / 2;
      const isBottomHalf = centerAngle > 90 && centerAngle < 270;
      const flip = isBottomHalf ? 180 : 0;
      const labelClass = g.jackpot
        ? "spin-wheel-label spin-wheel-label-glow spin-wheel-jackpot"
        : "spin-wheel-label";
      // The jackpot's sparkle is a separate element positioned closer to the
      // hub (purely radial offset) so it never widens the amount text and
      // overlaps neighboring slice labels.
      const star = g.jackpot
        ? `<span class="spin-wheel-star" style="transform: translate(-50%, -50%) rotate(${flip}deg);">✨</span>`
        : "";
      return `
        <div class="spin-wheel-spoke" style="transform: rotate(${centerAngle}deg);">
          <span class="${labelClass}" style="color:${g.textColor}; transform: translate(-50%, -50%) rotate(${flip}deg);">${g.label}</span>
          ${star}
        </div>`;
    })
    .join("");

  const overlay = document.createElement("div");
  overlay.id = "spin-wheel-modal-overlay";
  overlay.className = "auth-modal-overlay";
  overlay.innerHTML = `
    <div class="auth-modal spin-wheel-modal">
      <div class="auth-modal-header">
        <div class="auth-modal-title">🎡 Free Spin</div>
        <button class="auth-modal-close" id="spin-wheel-modal-close">×</button>
      </div>
      <div class="spin-wheel-modal-body">
        <div class="spin-wheel-outer">
          <div class="spin-wheel-pointer"></div>
          <div
            class="spin-wheel-disc"
            id="spin-wheel-disc"
            style="transform: rotate(${spinWheelRotation}deg); background: conic-gradient(from 0deg, ${gradientStops}), ${dividerLayer};"
          >
            ${labelsHtml}
          </div>
          <div class="spin-wheel-sheen"></div>
          <div class="spin-wheel-hub">🎁</div>
        </div>
        <div class="spin-wheel-result" id="spin-wheel-result"></div>
        <button class="btn spin-wheel-cta" id="spin-wheel-go-btn">SPIN THE WHEEL</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const close = () => {
    if (spinInProgress) return;
    overlay.remove();
  };

  const closeBtn = document.getElementById("spin-wheel-modal-close");
  if (closeBtn) closeBtn.addEventListener("click", close);

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  const goBtn = document.getElementById("spin-wheel-go-btn");
  if (goBtn) {
    goBtn.addEventListener("click", () => handleSpinWheelGo(slots, sliceDeg));
  }
}

async function handleSpinWheelGo(slots, sliceDeg) {
  if (spinInProgress || !supabaseClient || !currentUser) return;

  const spinInfo = getSpinInfo(currentUser);
  if (!spinInfo.ready) {
    alert(`Next free spin in ${spinInfo.formattedRemaining}.`);
    return;
  }

  const goBtn = document.getElementById("spin-wheel-go-btn");
  const closeBtn = document.getElementById("spin-wheel-modal-close");
  const discEl = document.getElementById("spin-wheel-disc");
  const resultEl = document.getElementById("spin-wheel-result");
  if (!discEl) return;

  spinInProgress = true;
  if (goBtn) {
    goBtn.disabled = true;
    goBtn.textContent = "Spinning...";
  }
  if (closeBtn) closeBtn.disabled = true;
  if (resultEl) {
    resultEl.textContent = "";
    resultEl.className = "spin-wheel-result";
  }

  let winIndex = 0;
  let prize = slots[0];

  try {
    const { data: claim, error } = await supabaseClient.rpc('rpc_claim_free_spin');
    if (error) throw error;

    const serverPrize = {
      amount: Number(claim.amount),
      jackpot: !!claim.jackpot,
    };
    const matchingIndexes = slots.map((slot, index) => slot.amount === serverPrize.amount ? index : -1).filter((index) => index >= 0);
    winIndex = matchingIndexes[Math.floor(Math.random() * matchingIndexes.length)] ?? 0;
    prize = { ...slots[winIndex], ...serverPrize };

    currentUser.last_daily_at = claim.last_daily_at;
    await loadCurrentUser();

    const centerAngle = winIndex * sliceDeg + sliceDeg / 2;
    const extraSpins = 6 + Math.floor(Math.random() * 3); // 6-8 full turns for effect
    const currentMod = ((spinWheelRotation % 360) + 360) % 360;
    const targetMod = (360 - centerAngle) % 360;
    let delta = targetMod - currentMod;
    if (delta < 0) delta += 360;
    spinWheelRotation += delta + extraSpins * 360;

    discEl.style.transform = `rotate(${spinWheelRotation}deg)`;

    setTimeout(() => {
      spinInProgress = false;
      if (goBtn) {
        goBtn.disabled = false;
        goBtn.textContent = "Spin again in 6h";
      }
      if (closeBtn) closeBtn.disabled = false;
      if (resultEl) {
        resultEl.textContent = `🎉 You won $${prize.amount.toFixed(2)}!`;
        resultEl.className = prize.jackpot ? "spin-wheel-result win-big" : "spin-wheel-result";
      }
      // Refresh the header banner/cooldown state behind the modal.
      render();
    }, 5200);
  } catch (err) {
    console.error(err);
    spinInProgress = false;
    if (goBtn) {
      goBtn.disabled = false;
      goBtn.textContent = "SPIN THE WHEEL";
    }
    if (closeBtn) closeBtn.disabled = false;
    alert(err.message || "Failed to spin the wheel. Please try again.");
  }
}

async function createMatchForGame(gameId, wager, maxPlayers = 2) {
  if (!supabaseClient || !currentUser) return null;

  const { data, error } = await supabaseClient.rpc('rpc_join_coin_match', {
    p_game_id: gameId,
    p_wager: wager,
    p_max_players: maxPlayers,
  });
  if (error) throw error;
  const match = data?.match;
  if (!match) throw new Error('Match entry failed');

  try {
    const pfGame = await ProvablyFair.createGame(gameId, match.id, currentUser.id);
    if (pfGame) {
      match.provablyFairId = pfGame.id;
      match.serverSeedHash = pfGame.serverSeedHash;
      match.serverSeed = pfGame.serverSeed;
      match.clientSeed = pfGame.clientSeed;
    }
  } catch (e) {
    console.error('Error creating provably fair record:', e);
  }

  return { match, slot: data.player_slot };
}

async function createCashMatchForGame(gameId, cashEntry) {
  if (!supabaseClient || !currentUser) return null;

  try {
    const { data, error } = await supabaseClient.rpc("rpc_join_cash_match", {
      p_game_id: gameId,
      p_entry: cashEntry,
    });

    if (error) {
      console.error("rpc_join_cash_match error", error);
      throw error;
    }

    // Create Provably Fair record for cash match
    if (data && data.id) {
      try {
        const pfGame = await ProvablyFair.createGame(gameId, data.id, currentUser.id);
        if (pfGame) {
          data.provablyFairId = pfGame.id;
          data.serverSeedHash = pfGame.serverSeedHash;
          data.serverSeed = pfGame.serverSeed;
          data.clientSeed = pfGame.clientSeed;
        }
      } catch (e) {
        console.error('Error creating provably fair record:', e);
      }
    }

    return data;
  } catch (err) {
    console.error("Failed to create cash match", err);
    throw err;
  }
}

function getWagerResultElementForGame(gameId) {
  return document.getElementById({
    "flappy-race": "flappy-wager-result",
    "avoid-germs": "germs-wager-result",
    "night-shift": "night-shift-wager-result",
    "geometry-rush": "geometry-rush-wager-result",
    "color-rush": "color-rush-wager-result",
    "speed-minesweeper": "speed-minesweeper-wager-result",
    "pro-golf": "pro-golf-wager-result",
    "midnight-bowling": "midnight-bowling-wager-result",
    "velocity-run": "velocity-run-wager-result",
    "rainline": "rainline-wager-result",
  }[gameId] || '');
}

async function submitMatchScore(matchId, playerSlot, score, finished = true) {
  if (!supabaseClient || !currentUser) return;
  const { data, error } = await supabaseClient.rpc('rpc_submit_match_score', {
    p_match_id: matchId,
    p_player_slot: playerSlot,
    p_score: Math.floor(score),
    p_finished: finished,
  });
  if (error) {
    console.error(error);
    throw error;
  }
  const match = data?.match;
  if (!match || !finished) return;

  const resultEl = getWagerResultElementForGame(match.game_id);
  const message = match.status === 'complete'
    ? (match.winner_id
      ? 'Match complete. Open Tournament Results to reveal your result.'
      : 'Match complete. Entry refunded.')
    : 'Score submitted. Waiting for the match to finish.';
  if (resultEl) resultEl.textContent = message;
  else if (match.status === 'complete') alert(message);
  if (match.status === 'complete') await loadCurrentUser();
}

async function submitMatchScoreLegacy(matchId, playerSlot, score, finished = true) {
  return;
  if (!supabaseClient || !currentUser) return;

  // Support player1, player2, or player3
  let field = "player1_score";
  if (playerSlot === "player2") field = "player2_score";
  else if (playerSlot === "player3") field = "player3_score";

  const { error } = await supabaseClient
    .from("matches")
    .update({ [field]: score })
    .eq("id", matchId);

  if (error) {
    console.error(error);
    throw error;
  }

  function getWagerResultElementForGame(gameId) {
    if (gameId === "flappy-race") {
      return document.getElementById("flappy-wager-result");
    }
    if (gameId === "avoid-germs") {
      return document.getElementById("germs-wager-result");
    }
    if (gameId === "night-shift") {
      return document.getElementById("night-shift-wager-result");
    }
    if (gameId === "geometry-rush") {
      return document.getElementById("geometry-rush-wager-result");
    }
    if (gameId === "color-rush") {
      return document.getElementById("color-rush-wager-result");
    }
    if (gameId === "speed-minesweeper") {
      return document.getElementById("speed-minesweeper-wager-result");
    }
    if (gameId === "pro-golf") {
      return document.getElementById("pro-golf-wager-result");
    }
    return null;
  }

  // After saving this score, see if the match is now resolvable on the client.
  try {
    const { data: match, error: fetchError } = await supabaseClient
      .from("matches")
      .select(
        "id, game_id, wager, cash_entry, currency, status, player1_id, player2_id, player3_id, player1_score, player2_score, player3_score, max_players, winner_id, created_at"
      )
      .eq("id", matchId)
      .single();

    if (fetchError) {
      console.error(fetchError);
      return;
    }

    // Live score update (mid-round): record it so a player who closes early
    // still has a score on the match, but don't resolve yet.
    if (!finished) return;

    // Track which players finished in the status column ("fin:p1,p2"), so a
    // match resolves the instant BOTH players hole out — not when someone has
    // merely submitted a live partial score.
    const fins = (match.status || "").startsWith("fin:")
      ? match.status.slice(4).split(",")
      : [];
    if (!fins.includes(playerSlot)) fins.push(playerSlot);
    const finStatus = `fin:${fins.sort().join(",")}`;
    if (match.status !== "complete" && match.status !== finStatus) {
      await supabaseClient.from("matches").update({ status: finStatus }).eq("id", match.id);
      match.status = finStatus;
    }

    const nowMs = Date.now();
    const createdMs = match.created_at ? new Date(match.created_at).getTime() : null;

    // Check if all players have joined and submitted scores
    const maxPlayers = match.max_players || 2;
    const allPlayersJoined = match.player1_id && match.player2_id && 
                             (maxPlayers < 3 || match.player3_id);
    // A match resolves when every joined player has FINISHED (status fin:pN),
    // not merely recorded a live score.
    const requiredSlots = ["player1", "player2"];
    if (match.player3_id) requiredSlots.push("player3");
    const allFinished = match.status === "complete" || requiredSlots.every((s) => fins.includes(s));

    if (!allPlayersJoined || !allFinished) {
      // Still waiting for the other player. If the match is older than the timeout,
      // resolve by score — a submitted score (even partial) stands, a missing one forfeits.
      if (createdMs && nowMs - createdMs >= MATCH_TIMEOUT_MS) {
        const s1 = match.player1_score, s2 = match.player2_score;
        if (match.player2_id && (s1 != null || s2 != null)) {
          const staleWinner =
            (s2 ?? -Infinity) > (s1 ?? -Infinity) ? match.player2_id :
            (s1 ?? -Infinity) > (s2 ?? -Infinity) ? match.player1_id : null;
          await supabaseClient
            .from("matches")
            .update(staleWinner ? { status: "complete", winner_id: staleWinner } : { status: "complete" })
            .eq("id", match.id)
            .neq("status", "complete");
          if (staleWinner) {
            console.info('Match ready to reveal', match.id);
          }
          return submitMatchScore(matchId, playerSlot, score);
        }
        // Conditional update: only flip to "complete" if the match hasn't
        // already been resolved with a real winner by a concurrent client
        // (e.g. the opponent finished right around the same time). If 0
        // rows are affected, someone else already settled this match -
        // re-fetch and show the real outcome instead of a stale tie.
        const { data: updatedRows, error: updateError } = await supabaseClient
          .from("matches")
          .update({ status: "complete" })
          .eq("id", match.id)
          .neq("status", "complete")
          .is("winner_id", null)
          .select("id");

        if (updateError) {
          console.error("Failed to mark timed-out match complete", updateError);
        }

        if (!updateError && (!updatedRows || updatedRows.length === 0)) {
          // Someone else already resolved this match with a real result.
          return submitMatchScore(matchId, playerSlot, score);
        }

        // Use the same tie refund guard as loadAndRenderWagers so we only
        // refund this player once per device.
        const refundKey = `tie_refunded_${match.id}_${currentUser.id}`;
        const isCashMatch = match.currency === "CASH";
        const refundAmount = isCashMatch ? match.cash_entry : match.wager;
        try {
          const already = window.localStorage.getItem(refundKey);
          if (!already && refundAmount) {
            if (isCashMatch) {
              await adjustCurrentUserCash(refundAmount);
            } else {
              await adjustCurrentUserCoins(refundAmount);
            }
            window.localStorage.setItem(refundKey, "1");
            await loadCurrentUser();
          }
        } catch (e) {
          console.error("Failed to process timeout tie refund", e);
        }

        const resultEl = getWagerResultElementForGame(match.game_id);
        if (resultEl) {
          resultEl.innerHTML = `<span style="color:#fbbf24;font-weight:bold;font-size:1.1rem;">⏰ TIMEOUT</span> <span style="color:#fcd34d;">Opponent didn't finish - Entry refunded</span>`;
        } else {
          alert("Opponent did not finish in time. Entry refunded.");
        }
      }
      return;
    }

    // If a winner is already recorded, the backend may already have settled
    // payouts via rpc_settle_match (which is idempotent). Just refresh coins
    // and show the outcome.
    if (match.winner_id) {
      const isWinner = match.winner_id === currentUser.id;

      // Either winner or loser balances may have changed on the backend,
      // so refresh the current user's profile regardless.
      await loadCurrentUser();

      const isCashMatch = match.currency === "CASH";
      const entryAmount = isCashMatch ? match.cash_entry : match.wager;
      const playerCount = match.max_players || 2;
      const total = entryAmount * playerCount;
      const fee = isCashMatch ? (total * 0.15) : Math.round(total * 0.15);
      const prize = total - fee;

      const resultEl = getWagerResultElementForGame(match.game_id);
      if (resultEl) {
        if (!match.winner_id) {
          resultEl.innerHTML = `<span style="color:#fbbf24;font-weight:bold;font-size:1.1rem;">🤝 TIE GAME!</span> <span style="color:#fcd34d;">Entry refunded</span>`;
        } else if (isWinner) {
          const prizeLabel = isCashMatch ? `$${prize.toFixed(2)}` : `${prize} coins`;
          resultEl.textContent = 'Match complete. Open Tournament Results to reveal your result.';
        } else {
          const lossLabel = isCashMatch ? `$${entryAmount.toFixed(2)}` : `${entryAmount} coins`;
          resultEl.textContent = 'Match complete. Open Tournament Results to reveal your result.';
        }
      }

      return;
    }

    let winnerId = null;
    let loserId = null;

    // Determine winner based on scores (supports 2 or 3 players)
    const scores = [
      { id: match.player1_id, score: match.player1_score || 0 },
      { id: match.player2_id, score: match.player2_score || 0 },
    ];
    if (match.player3_id) {
      scores.push({ id: match.player3_id, score: match.player3_score || 0 });
    }
    
    // Sort by score descending
    scores.sort((a, b) => b.score - a.score);
    
    // Winner is highest score, but only if no tie for first
    if (scores[0].score > scores[1].score) {
      winnerId = scores[0].id;
    }

    if (!winnerId) {
      // Tie: mark complete with no winner. Refunds are handled per-client in loadAndRenderWagers.
      await supabaseClient
        .from("matches")
        .update({ status: "complete" })
        .eq("id", match.id);
      const resultEl = getWagerResultElementForGame(match.game_id);
      if (resultEl) {
        resultEl.innerHTML = `<span style="color:#fbbf24;font-weight:bold;font-size:1.1rem;">🤝 TIE GAME!</span> <span style="color:#fcd34d;">Entry refunded</span>`;
      } else {
        alert("TIE GAME! Entry refunded.");
      }
      return;
    }

    // Record the winner on the match.
    await supabaseClient
      .from("matches")
      .update({
        status: "complete",
        winner_id: winnerId,
      })
      .eq("id", match.id);

    // Any client that completes the match now calls rpc_settle_match.
    // The SQL function ensures only participants can settle and uses
    // settled_at to avoid double-paying.
    console.info('Match ready to reveal', match.id);

    // Refresh the user's balance after potential settlement.
    await loadCurrentUser();

    const isCashMatch = match.currency === "CASH";
    const entryAmount = isCashMatch ? match.cash_entry : match.wager;
    const playerCount = match.max_players || 2;
    const total = entryAmount * playerCount;
    const fee = isCashMatch ? (total * 0.15) : Math.round(total * 0.15);
    const prize = total - fee;

    if (winnerId === currentUser.id) {
      const resultEl = getWagerResultElementForGame(match.game_id);
      const prizeLabel = isCashMatch ? `$${prize.toFixed(2)}` : `${prize} coins`;
      if (resultEl) {
        resultEl.textContent = 'Match complete. Open Tournament Results to reveal your result.';
      } else {
        alert('Match complete. Open Tournament Results to reveal your result.');
      }
    } else if (loserId === currentUser.id) {
      // Loser already paid entry on start; no further changes.
      const resultEl = getWagerResultElementForGame(match.game_id);
      const lossLabel = isCashMatch ? `$${entryAmount.toFixed(2)}` : `${entryAmount} coins`;
      if (resultEl) {
        resultEl.textContent = 'Match complete. Open Tournament Results to reveal your result.';
      } else {
        alert('Match complete. Open Tournament Results to reveal your result.');
      }
    }
  } catch (e) {
    console.error(e);
  }
}

async function findOrCreateGermsMatch(wagerAmount) {
  if (!supabaseClient || !currentUser) return { match: null, slot: null };
  const joined = await createMatchForGame("avoid-germs", wagerAmount, 2);
  const pfData = await ProvablyFair.getVerificationData(joined.match.id);
  if (pfData) {
    joined.match.provablyFairId = pfData.id;
    joined.match.serverSeedHash = pfData.server_seed_hash;
    joined.match.serverSeed = pfData.server_seed;
  }
  return joined;
}

async function loadAndRenderWagers() {
  const container = document.getElementById("wagers-content");
  if (!container || !supabaseClient || !currentUser) return;

  stopResultsWatch();
  container.textContent = "Loading...";

  // Load regular matches
  const { data, error } = await supabaseClient
    .from("matches")
    .select(
      "id, game_id, wager, cash_entry, currency, status, winner_id, player1_id, player2_id, player3_id, max_players, player1_score, player2_score, player3_score, player1_started_at, player2_started_at, player3_started_at, created_at, settled_at, refunded_at"
    )
    // Only show matches this user participated in
    .or(`player1_id.eq.${currentUser.id},player2_id.eq.${currentUser.id},player3_id.eq.${currentUser.id}`)
    .order("created_at", { ascending: false })
    .limit(20);
  
  // Load Speed Dash races - get lobby IDs from race_lobbies where user participated
  const { data: myRaces, error: racesErr } = await supabaseClient
    .from("race_participants")
    .select("lobby_id, position, lane")
    .eq("player_id", currentUser.id)
    .limit(50);
  
  console.log('[Wagers] Race participants found:', myRaces?.length, 'error:', racesErr);
  
  let speedDashData = [];
  if (myRaces && myRaces.length > 0) {
    // Get unique lobby IDs
    const lobbyIds = [...new Set(myRaces.map(r => r.lobby_id))];
    console.log('[Wagers] Unique lobby IDs:', lobbyIds.length, lobbyIds);
    const { data: lobbies } = await supabaseClient
      .from("race_lobbies")
      .select("id, distance, entry_fee, currency, status, winner_id, created_at")
      .in("id", lobbyIds)
      .order("created_at", { ascending: false });
    
    if (lobbies) {
      // Get all participants for these lobbies
      const { data: allParticipants } = await supabaseClient
        .from("race_participants")
        .select("lobby_id, player_id, position, username")
        .in("lobby_id", lobbyIds);
      
      speedDashData = lobbies.map(lobby => {
        const participants = allParticipants?.filter(p => p.lobby_id === lobby.id) || [];
        const myParticipant = participants.find(p => p.player_id === currentUser.id);
        const opponents = participants.filter(p => p.player_id !== currentUser.id);
        
        // Build opponent names string (handles 1, 2, or more opponents)
        const oppNames = opponents.map(o => o.username || 'Player').join(' & ');
        
        return {
          id: lobby.id,
          game_id: "speed-dash",
          wager: lobby.currency === "COIN" ? lobby.entry_fee : 0,
          cash_entry: lobby.currency === "CASH" ? lobby.entry_fee : 0,
          currency: lobby.currency,
          status: lobby.status === "finished" ? "complete" : lobby.status,
          winner_id: lobby.winner_id,
          player1_id: currentUser.id,
          player2_id: opponents[0]?.player_id || null,
          player1_score: myParticipant?.position || 0,
          player2_score: opponents[0]?.position || 0,
          created_at: lobby.created_at,
          _isSpeedDash: true,
          _oppUsername: oppNames || null,
          _playerCount: participants.length
        };
      });
    }
  }
  
  // Combine and sort by date
  const allMatches = [...(data || []), ...speedDashData]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 30);

  if (error) {
    console.error(error);
    container.textContent = "Failed to load wagers.";
    return;
  }

  if (allMatches.length === 0) {
    container.textContent = "No wagers yet. Play a wager game to see it here.";
    return;
  }

  // Ask the server to resolve timed-out matches only after every seat is filled.
  let balanceMayHaveChanged = false;
  for (const m of (data || [])) {
    const isParticipant = [m.player1_id, m.player2_id, m.player3_id].includes(currentUser.id);
    const seats = [m.player1_id, m.player2_id, m.player3_id].filter(Boolean).length;
    const stale = m.status !== 'complete' && seats >= (m.max_players || 2)
      && m.created_at && Date.now() - new Date(m.created_at).getTime() >= MATCH_TIMEOUT_MS;
    if (!isParticipant || !stale) continue;
    try {
      const { data: swept, error: sweepError } = await supabaseClient.rpc('rpc_sweep_match', { p_match_id: m.id });
      if (sweepError) throw sweepError;
      if (swept?.match) Object.assign(m, swept.match);
      balanceMayHaveChanged = balanceMayHaveChanged || Boolean(m.refunded_at);
    } catch (e) {
      console.error('Failed to resolve or refund match', e);
    }
  }
  if (balanceMayHaveChanged) await loadCurrentUser(false);

  // Load fees_ledger rows for these matches so we can compute net +/- per match.
  // Only for regular matches (not speed dash)
  const regularMatchIds = (data || []).map((m) => m.id);
  let revealsByMatchId = {};
  let revealAvailable = false;
  if (regularMatchIds.length) {
    const { data: reveals, error: revealError } = await supabaseClient
      .from('match_reveals').select('match_id,outcome,payout_amount,currency')
      .eq('player_id', currentUser.id).in('match_id', regularMatchIds);
    if (!revealError) {
      revealAvailable = true;
      revealsByMatchId = Object.fromEntries((reveals || []).map((entry) => [entry.match_id, entry]));
    } else {
      console.error('Reveal setup is unavailable', revealError);
    }
  }
  const raceLobbyIds = speedDashData.map((race) => race.id);
  let revealsByRaceId = {};
  if (raceLobbyIds.length) {
    const { data: raceReveals, error: raceRevealError } = await supabaseClient
      .from('race_reveals').select('race_lobby_id,outcome,payout_amount,currency')
      .eq('player_id', currentUser.id).in('race_lobby_id', raceLobbyIds);
    if (!raceRevealError) {
      revealAvailable = true;
      revealsByRaceId = Object.fromEntries((raceReveals || []).map((entry) => [entry.race_lobby_id, entry]));
    } else {
      console.error('Race reveal setup is unavailable', raceRevealError);
    }
  }

  let ledgerByMatchId = {};
  if (regularMatchIds.length > 0) {
    try {
      const { data: ledgerRows, error: ledgerError } = await supabaseClient
        .from("fees_ledger")
        .select(
          "match_id, total_entry, fee_amount, payout_amount, winner_id, created_at, currency"
        )
        .in("match_id", regularMatchIds);

      if (!ledgerError && ledgerRows) {
        ledgerByMatchId = Object.fromEntries(
          ledgerRows.map((r) => [r.match_id, r])
        );
      }
    } catch (e) {
      console.error("Failed to load fees_ledger for wagers", e);
    }
  }

  // Load usernames for opponents so we can show who you played against.
  const idSet = new Set();
  for (const m of allMatches) {
    if (m.player1_id) idSet.add(m.player1_id);
    if (m.player2_id) idSet.add(m.player2_id);
  }

  const allIds = Array.from(idSet);
  let profilesById = {};
  if (allIds.length > 0) {
    try {
      const { data: profiles, error: profilesError } = await supabaseClient
        .from("profiles")
        .select("id, username")
        .in("id", allIds);

      if (!profilesError && profiles) {
        profilesById = Object.fromEntries(
          profiles.map((p) => [p.id, p.username || "Unknown"])
        );
      }
    } catch (e) {
      console.error("Failed to load opponent usernames", e);
    }
  }

  // Enrich matches with net amounts and basic stats
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

  let totalCount = 0;
  let winCount = 0;
  let lossCount = 0;
  let tieCount = 0;
  let netAll = 0;
  let net24h = 0;

  // Load provably fair data for all matches
  const allMatchIds = allMatches.map(m => m.id);
  let provablyFairByGameId = {};
  if (allMatchIds.length > 0) {
    try {
      const { data: pfData } = await supabaseClient
        .from("provably_fair_games")
        .select("game_id, server_seed_hash, server_seed, is_revealed")
        .in("game_id", allMatchIds);
      
      if (pfData) {
        provablyFairByGameId = Object.fromEntries(
          pfData.map(pf => [pf.game_id, pf])
        );
      }
    } catch (e) {
      console.error("Failed to load provably fair data", e);
    }
  }

  const enriched = allMatches.map((m) => {
    const game = gameCards.find((g) => g.id === m.game_id);
    const title = game ? game.title : (m.game_id === "speed-dash" ? "Speed Dash" : m.game_id);

    const isPlayer1 = m.player1_id === currentUser.id;
    const oppId = isPlayer1 ? m.player2_id : m.player1_id;
    // For speed dash, use the stored opponent username
    const oppName = m._oppUsername 
      ? m._oppUsername 
      : (oppId ? profilesById[oppId] || "Unknown player" : "Waiting for opponent");

    let statusLabel = m.status;
    let statusKey = "pending";
    let isWin = false;
    let isLoss = false;
    let isTie = false;

    const filledSeats = [m.player1_id, m.player2_id, m.player3_id].filter(Boolean).length;
    if (m.refunded_at || m.status === "cancelled") {
      const refundEntry = m.currency === "CASH" ? (m.cash_entry || 0) : (m.wager || 0);
      statusLabel = m.status === "cancelled"
        ? (m.currency === "CASH" ? `Cancelled - $${refundEntry.toFixed(2)} refunded` : `Cancelled - ${refundEntry} coins refunded`)
        : (m.currency === "CASH" ? `Refunded $${refundEntry.toFixed(2)}` : `Refunded ${refundEntry} coins`);
      statusKey = "tie";
      isTie = true;
    } else if (m.status !== "complete" && filledSeats < (m.max_players || 2)) {
      statusLabel = "Pending opponent";
      statusKey = "pending";
    } else if (m.status !== "complete") {
      statusLabel = "In progress";
      statusKey = "inprogress";
    } else if (m.status === "complete") {
      if (!m.winner_id) {
        if (m.refunded_at) {
          const refundEntry = m.currency === "CASH" ? (m.cash_entry || 0) : (m.wager || 0);
          statusLabel = m.currency === "CASH" ? `Refunded $${refundEntry.toFixed(2)}` : `Refunded ${refundEntry} coins`;
          statusKey = "tie";
          isTie = true;
        } else {
          statusLabel = "Needs review";
          statusKey = "review";
        }
      } else if (m.winner_id === currentUser.id) {
        statusLabel = "Completed - you won";
        statusKey = "win";
        isWin = true;
      } else {
        statusLabel = "Completed - you lost";
        statusKey = "loss";
        isLoss = true;
      }
    }

    const myScore = isPlayer1 ? m.player1_score : m.player2_score;
    const oppScore = isPlayer1 ? m.player2_score : m.player1_score;
    const scoreLabel =
      myScore === null && oppScore === null
        ? "Scores: -- / --"
        : `Scores: you ${myScore ?? "-"} vs opp ${oppScore ?? "-"}`;

    // Compute net relative to before the match (for summaries)
    // and a separate displayAmount used in the UI.
    const isCash = m.currency === "CASH";
    const entryAmount = isCash ? (m.cash_entry || 0) : (m.wager || 0);

    let net = 0;
    let displayAmount = 0;
    const ledger = ledgerByMatchId[m.id];

    if (m.status === "complete" && ledger && ledger.winner_id && !isTie) {
      if (ledger.winner_id === currentUser.id) {
        // Winner: paid entry, then received payout_amount
        const payout = ledger.payout_amount || 0;
        net = payout - entryAmount; // profit for summaries
        displayAmount = payout; // show total payout in UI
      } else {
        // Loser: only lost the entry fee
        net = -entryAmount;
        displayAmount = -entryAmount;
      }
    } else if (m.status === "complete" && isTie) {
      net = 0;
      displayAmount = entryAmount; // show the refunded entry, not $0
    } else if (m.status === "complete" && !ledger) {
      // Fallback for older matches without ledger rows
      const total = entryAmount * 2;
      const fee = isCash ? (total * 0.15) : Math.round(total * 0.15);
      const prize = total - fee;
      if (isWin) {
        net = prize - entryAmount;
        displayAmount = prize;
      } else if (isLoss) {
        net = -entryAmount;
        displayAmount = -entryAmount;
      }
    } else if (isTie) {
      // Admin-cancelled / refunded match: entry came back to the player
      net = 0;
      displayAmount = entryAmount;
    } else if (m.status === "open" || m.status === "active") {
      // Pending match: show entry amount as pending
      displayAmount = -entryAmount; // negative because it's been paid
    }

    const reveal = m._isSpeedDash ? revealsByRaceId[m.id] : revealsByMatchId[m.id];
    if (reveal) {
      isWin = reveal.outcome === 'won';
      isLoss = reveal.outcome === 'lost';
      isTie = reveal.outcome === 'refunded';
      statusKey = isWin ? 'win' : isLoss ? 'loss' : 'tie';
      statusLabel = isWin ? 'Revealed - you won' : isLoss ? 'Revealed - you lost' : 'Refunded';
      displayAmount = isLoss ? -entryAmount : Number(reveal.payout_amount);
      net = isWin ? displayAmount - entryAmount : isLoss ? -entryAmount : 0;
    }
    const createdAt = new Date(m.created_at);
    const inLast24h = createdAt >= dayAgo;

    // Update aggregates only for matches that are part of the new
    // settlement/fee system: normally those with a fees_ledger row or ties.
    // However, if this user lost a match and cannot see the ledger row due
    // to RLS, we still want to count their loss (net is already -wager).
    const hasLedger = !!ledger;
    const shouldCountInTotals = hasLedger || !!reveal || isTie || (isLoss && !hasLedger);
    if (m.status === "complete" && shouldCountInTotals) {
      totalCount += 1;
      if (isWin) winCount += 1;
      else if (isLoss) lossCount += 1;
      else if (isTie) tieCount += 1;

      netAll += net;
      if (inLast24h) {
        net24h += net;
      }
    }

    // Get provably fair data for this match
    const pfData = provablyFairByGameId[m.id];
    
    return {
      match: m,
      title,
      oppName,
      statusLabel,
      statusKey,
      scoreLabel,
      net,
      displayAmount,
      isWin,
      isLoss,
      isTie,
      createdAt,
      isCash,
      entryAmount,
      provablyFair: pfData || null,
      unrevealed: m.status === 'complete' && Boolean(m.winner_id) && !reveal,
      reveal: reveal || null,
    };
  });

  // Apply filter for the list view
  const filtered = enriched.filter((row) => {
    if (wagersFilter === "wins") return !row.unrevealed && row.isWin;
    if (wagersFilter === "losses") return !row.unrevealed && row.isLoss;
    if (wagersFilter === "today") {
      const todayLocal = new Date();
      todayLocal.setHours(0, 0, 0, 0);
      return row.createdAt >= todayLocal;
    }
    return true; // all
  });

  const rowsHtml = filtered
    .map((row) => {
      const { match: m } = row;

      const amt = row.displayAmount ?? row.net;
      const isPending = m.status !== 'complete';

      let amountLabel;
      let amountClass;
      
      if (row.isCash) {
        // Cash formatting
        if (isPending) {
          amountLabel = `-$${row.entryAmount.toFixed(2)} entry`;
          amountClass = "wager-net-pending";
        } else if (amt === 0) {
          amountLabel = "$0.00";
          amountClass = "wager-net-zero";
        } else if (amt > 0) {
          amountLabel = `+$${amt.toFixed(2)}`;
          amountClass = "wager-net-positive";
        } else {
          amountLabel = `-$${Math.abs(amt).toFixed(2)}`;
          amountClass = "wager-net-negative";
        }
      } else {
        // Coin formatting
        if (isPending) {
          amountLabel = `-${row.entryAmount} entry`;
          amountClass = "wager-net-pending";
        } else if (amt === 0) {
          amountLabel = "0 coins";
          amountClass = "wager-net-zero";
        } else if (amt > 0) {
          amountLabel = `+${amt} coins`;
          amountClass = "wager-net-positive";
        } else {
          amountLabel = `${amt} coins`;
          amountClass = "wager-net-negative";
        }
      }

      // Generate verify button if provably fair data exists
      const verifyBtn = row.provablyFair
        ? `<button class="btn btn-secondary verify-pf-btn" data-match-id="${m.id}" data-hash="${escapeResultText(row.provablyFair.server_seed_hash)}" data-seed="${escapeResultText(row.provablyFair.is_revealed ? row.provablyFair.server_seed : '')}" style="padding:0.15rem 0.45rem;font-size:0.62rem;min-height:auto;">Verify</button>`
        : '';

      return `<div class="wager-row">
        <div class="wager-main">
          <div class="wager-title">${escapeResultText(row.title)}</div>
          <div class="wager-meta">
            <span class="wager-opponent">vs ${escapeResultText(row.oppName)}</span>
            <span class="wager-dot">•</span>
            <span class="wager-time">${row.createdAt.toLocaleString()}</span>
          </div>
          <div class="wager-scores">${row.unrevealed ? 'Your result is ready to reveal' : row.scoreLabel}</div>
        </div>
        <div class="wager-side">
          <div class="wager-amount ${row.unrevealed ? 'wager-net-pending' : amountClass}">${row.unrevealed ? 'Ready' : amountLabel}</div>
          <div class="wager-actions">
            ${row.unrevealed ? `<button class="btn reveal-match-btn" data-reveal-match="${m.id}" ${revealAvailable ? '' : 'disabled title="Result service is unavailable. Refresh Results or try again shortly."'}>${revealAvailable ? 'Reveal result' : 'Reveal unavailable'}</button>` : `<span class="status-pill status-${row.statusKey}">${row.statusLabel}</span>`}
            ${row.unrevealed ? '' : verifyBtn}
          </div>
        </div>
      </div>`;
    })
    .join("");

  container.innerHTML = rowsHtml;
  startResultsWatch(data || [], container);
  container.querySelectorAll('[data-reveal-match]').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = 'Revealing…';
      try {
        const row = enriched.find((entry) => entry.match.id === button.dataset.revealMatch);
        const result = row?.match._isSpeedDash
          ? await requestRaceReveal(button.dataset.revealMatch)
          : await requestMatchReveal(button.dataset.revealMatch);
        const dialog = document.createElement('dialog');
        dialog.className = `result-reveal result-reveal--${result.outcome}`;
        const title = document.createElement('h2');
        title.textContent = result.outcome === 'won' ? 'You won!' : result.outcome === 'lost' ? 'You lost' : 'Entry refunded';
        const detail = document.createElement('p');
        const amount = result.currency === 'CASH' ? `$${Number(result.payout_amount).toFixed(2)}` : `${Number(result.payout_amount)} coins`;
        const entry = enriched.find((row) => row.match.id === result.match_id)?.entryAmount || 0;
        const entryLabel = result.currency === 'CASH' ? `$${Number(entry).toFixed(2)}` : `${entry} coins`;
        detail.textContent = result.outcome === 'won'
          ? `${amount} ${result.credited_now ? 'added to your balance' : 'was already credited — no duplicate payment'}`
          : result.outcome === 'lost' ? `-${entryLabel} entry, paid when you joined. No additional charge.` : `${amount} entry refund`;
        const close = document.createElement('button');
        close.className = 'btn';
        close.textContent = 'Continue';
        close.onclick = () => dialog.close();
        dialog.addEventListener('close', () => dialog.remove(), { once: true });
        dialog.append(title, detail, close);
        document.body.append(dialog);
        dialog.showModal();
        await loadCurrentUser();
      } catch (error) {
        button.disabled = false;
        button.textContent = 'Retry reveal';
        alert(error.message || 'Reveal failed. Your result is still available to retry.');
      }
    });
  });
  
  // Add click handlers for verify buttons
  container.querySelectorAll('.verify-pf-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const matchId = btn.getAttribute('data-match-id');
      const hash = btn.getAttribute('data-hash');
      const seed = btn.getAttribute('data-seed');
      showProvablyFairInfo(hash, seed, matchId);
    });
  });
}

function escapeResultText(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

async function requestMatchReveal(matchId) {
  if (!currentUser || !supabaseClient) throw new Error('Sign in to reveal a result.');
  if (typeof matchId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(matchId)) {
    throw new Error('Invalid match. Refresh Results and try again.');
  }
  const userId = currentUser.id;
  const { data: result, error } = await supabaseClient.rpc('rpc_reveal_match', { p_match_id: matchId });
  if (error) throw error;
  if (!result || result.match_id !== matchId || result.player_id !== userId || currentUser?.id !== userId
      || !['won', 'lost', 'refunded'].includes(result.outcome) || !['CASH', 'COIN'].includes(result.currency)
      || result.payout_amount == null || !Number.isFinite(Number(result.payout_amount)) || Number(result.payout_amount) < 0) {
    throw new Error('Could not read the reveal receipt. Refresh Results before trying again.');
  }
  return result;
}

async function requestRaceReveal(lobbyId) {
  if (!currentUser || !supabaseClient) throw new Error('Sign in to reveal a result.');
  if (typeof lobbyId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(lobbyId)) {
    throw new Error('Invalid race. Refresh Results and try again.');
  }
  const userId = currentUser.id;
  const { data: result, error } = await supabaseClient.rpc('rpc_reveal_race', { p_lobby_id: lobbyId });
  if (error) throw error;
  if (!result || result.race_lobby_id !== lobbyId || result.player_id !== userId || currentUser?.id !== userId
      || !['won', 'lost', 'refunded'].includes(result.outcome) || !['CASH', 'COIN'].includes(result.currency)
      || result.payout_amount == null || !Number.isFinite(Number(result.payout_amount)) || Number(result.payout_amount) < 0) {
    throw new Error('Could not read the reveal receipt. Refresh Results before trying again.');
  }
  return { ...result, match_id: lobbyId };
}

async function loadLeaderboardForGame(gameId, containerId) {
  if (!supabaseClient) return;

  const container = document.getElementById(containerId);
  if (!container) return;

  container.textContent = "Loading leaderboard...";

  try {
    const { data, error } = await supabaseClient
      .from("game_leaderboard")
      .select("username, best_score")
      .eq("game_id", gameId)
      .order("best_score", { ascending: false })
      .limit(5);

    if (error) {
      console.error(error);
      container.textContent = "Failed to load leaderboard.";
      return;
    }

    if (!data || !data.length) {
      container.textContent = "No scores yet. Be the first to set a record!";
      return;
    }

    container.innerHTML = data
      .map(
        (row, index) => `
          <div class="leaderboard-row" style="display:flex;justify-content:space-between;align-items:center;padding:0.15rem 0;font-size:0.8rem;">
            <span style="opacity:0.75;">#${index + 1}</span>
            <span style="flex:1;margin-left:0.35rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">@${row.username}</span>
            <span style="font-variant-numeric:tabular-nums;">${row.best_score}</span>
          </div>
        `
      )
      .join("");
  } catch (err) {
    console.error(err);
    container.textContent = "Failed to load leaderboard.";
  }
}

// --- Speed Dash (Live Race) ---
function mountSpeedDash() {
  const root = document.getElementById("game-root");
  if (!root) return;

  root.innerHTML = `
    <div id="speed-dash-container" style="width:100%;max-width:700px;margin:0 auto;">
      <div id="speed-dash-lobby" style="text-align:center;">
        <h3 style="margin-bottom:1rem;">Speed Dash</h3>
        <p class="small-text" style="margin-bottom:1rem;">Click fast to sprint! First to the finish line wins.</p>
        
        <!-- Mode toggle: Coins / Cash (coin option hidden for now) -->
        <div class="mode-toggle" style="display:none;justify-content:center;gap:0.25rem;margin-bottom:1rem;">
          <button class="btn btn-secondary" id="dash-mode-coin" style="padding:0.3rem 1rem;font-size:0.85rem;">Coins</button>
          <button class="btn btn-secondary active" id="dash-mode-cash" style="padding:0.3rem 1rem;font-size:0.85rem;">💵 Cash</button>
        </div>
        
        <div style="margin-bottom:1rem;display:flex;gap:1rem;justify-content:center;flex-wrap:wrap;">
          <div>
            <label class="small-text">Distance:</label>
            <select id="dash-distance" style="margin-left:0.5rem;padding:0.25rem;">
              <option value="100">100m</option>
              <option value="200">200m</option>
              <option value="400">400m</option>
            </select>
          </div>
          <div>
            <label class="small-text">Players:</label>
            <select id="dash-players" style="margin-left:0.5rem;padding:0.25rem;">
              <option value="2">2 players</option>
              <option value="3">3 players</option>
            </select>
          </div>
        </div>
        
        <!-- Coin entry controls (hidden for now) -->
        <div id="dash-coin-controls" style="display:none;margin-bottom:1rem;">
          <label class="small-text">Entry:</label>
          <select id="dash-entry" style="margin-left:0.5rem;padding:0.25rem;">
            <option value="50">50 coins</option>
            <option value="100">100 coins</option>
            <option value="500">500 coins</option>
          </select>
          <div class="small-text" id="dash-coin-payout" style="margin-top:0.25rem;color:#4ade80;">Win: 85 coins (after 15% fee)</div>
        </div>
        
        <!-- Cash entry controls -->
        <div id="dash-cash-controls" style="margin-bottom:1rem;">
          <div class="bet-controls" style="justify-content:center;">
            <button class="bet-btn" id="dash-cash-down">-</button>
            <span class="bet-label" id="dash-cash-label">Entry: $1.00</span>
            <button class="bet-btn" id="dash-cash-up">+</button>
          </div>
          <div class="small-text" id="dash-cash-payout" style="margin-top:0.25rem;color:#4ade80;">Win: $1.70 (after 15% fee)</div>
          <div class="small-text" id="dash-cash-balance" style="margin-top:0.25rem;color:#9ca3af;"></div>
        </div>
        
        <button id="dash-find-race" class="btn">Find Race</button>
        <div id="dash-status" class="small-text" style="margin-top:1rem;min-height:2em;"></div>
        
        <div id="dash-waiting" style="display:none;margin-top:1rem;padding:2rem;background:#1e293b;border-radius:12px;">
          <div style="font-size:1.2rem;margin-bottom:0.5rem;">Finding Opponent...</div>
          <div id="dash-match-info" style="font-size:0.9rem;color:#4ade80;margin-bottom:0.5rem;"></div>
          <div id="dash-player-count" style="font-size:2.5rem;font-weight:bold;margin:1rem 0;color:#3b82f6;">0 / ?</div>
          <div id="dash-player-list" style="font-size:1rem;margin-bottom:0.5rem;min-height:1.5em;">Waiting...</div>
          <div id="dash-debug" class="small-text" style="color:#f97316;margin-bottom:0.75rem;min-height:1em;"></div>
          <div class="small-text" style="color:#9ca3af;margin-bottom:1rem;">Race starts when opponent joins with same entry</div>
          <button id="dash-cancel" class="btn btn-secondary">Cancel & Refund</button>
        </div>
      </div>
      
      <div id="speed-dash-race" style="display:none;">
        <div id="dash-countdown" style="text-align:center;font-size:3rem;font-weight:bold;margin-bottom:1rem;display:none;"></div>
        
        <div id="dash-track" style="position:relative;background:#1e293b;border-radius:8px;padding:1rem;margin-bottom:1rem;">
          <!-- Lanes will be rendered here -->
        </div>
        
        <div id="dash-click-zone" style="background:linear-gradient(135deg,#3b82f6,#8b5cf6);border-radius:12px;padding:2rem;text-align:center;cursor:pointer;user-select:none;touch-action:manipulation;">
          <div style="font-size:1.5rem;font-weight:bold;color:white;">TAP TO RUN!</div>
          <div style="font-size:0.9rem;color:rgba(255,255,255,0.8);margin-top:0.5rem;">Click/tap as fast as you can</div>
          <div style="display:flex;justify-content:center;gap:1.5rem;margin-top:1rem;font-size:0.75rem;color:rgba(255,255,255,0.7);">
            <div style="display:flex;align-items:center;gap:0.3rem;">
              <span style="color:#22c55e;">🏃</span> Stamina matters!
            </div>
            <div style="display:flex;align-items:center;gap:0.3rem;">
              <span style="color:#f59e0b;">⚡</span> Pace yourself
            </div>
          </div>
        </div>
        
        <div style="background:#1e293b;border-radius:8px;padding:0.75rem;margin-top:0.5rem;font-size:0.8rem;color:#9ca3af;">
          <div style="font-weight:bold;color:#fbbf24;margin-bottom:0.3rem;">💡 Pro Tip: Stamina System</div>
          <div>Clicking too fast drains your stamina! When stamina is low, each click moves you less. Find the perfect rhythm - fast but sustainable!</div>
        </div>
        
        <div id="dash-result" style="display:none;text-align:center;margin-top:1rem;">
          <div id="dash-result-text" style="font-size:1.5rem;font-weight:bold;"></div>
          <button id="dash-play-again" class="btn" style="margin-top:1rem;">Play Again</button>
        </div>
      </div>
    </div>
  `;

  const distanceSelect = document.getElementById("dash-distance");
  const entrySelect = document.getElementById("dash-entry");
  const findRaceBtn = document.getElementById("dash-find-race");
  const statusEl = document.getElementById("dash-status");
  const waitingEl = document.getElementById("dash-waiting");
  const playerCountEl = document.getElementById("dash-player-count");
  const cancelBtn = document.getElementById("dash-cancel");
  const lobbyEl = document.getElementById("speed-dash-lobby");
  const raceEl = document.getElementById("speed-dash-race");
  const trackEl = document.getElementById("dash-track");
  const clickZoneEl = document.getElementById("dash-click-zone");
  const countdownEl = document.getElementById("dash-countdown");
  const resultEl = document.getElementById("dash-result");
  const resultTextEl = document.getElementById("dash-result-text");
  const playAgainBtn = document.getElementById("dash-play-again");
  const debugEl = document.getElementById("dash-debug");
  
  // Cash mode elements
  const modeCoinBtn = document.getElementById("dash-mode-coin");
  const modeCashBtn = document.getElementById("dash-mode-cash");
  const coinControlsEl = document.getElementById("dash-coin-controls");
  const cashControlsEl = document.getElementById("dash-cash-controls");
  const cashDownBtn = document.getElementById("dash-cash-down");
  const cashUpBtn = document.getElementById("dash-cash-up");
  const cashLabelEl = document.getElementById("dash-cash-label");
  const cashPayoutEl = document.getElementById("dash-cash-payout");
  const cashBalanceEl = document.getElementById("dash-cash-balance");
  const coinPayoutEl = document.getElementById("dash-coin-payout");
  
  // Cash mode state (coin wagers hidden for now, default to cash)
  let dashCashMode = true;
  const DASH_CASH_ENTRIES = [0.25, 0.50, 1.00, 2.00, 5.00, 10.00, 25.00];
  let dashCashIndex = 2; // Default to $1.00
  
  function getSelectedPlayerCount() {
    const playersSelect = document.getElementById("dash-players");
    return playersSelect ? parseInt(playersSelect.value) : 2;
  }
  
  function updateDashCashUI() {
    const entry = DASH_CASH_ENTRIES[dashCashIndex];
    const playerCount = getSelectedPlayerCount();
    const prize = (entry * playerCount * 0.85).toFixed(2);
    if (cashLabelEl) cashLabelEl.textContent = `Entry: $${entry.toFixed(2)}`;
    if (cashPayoutEl) cashPayoutEl.textContent = `Win: $${prize} (after 15% fee)`;
    if (cashBalanceEl && currentUser) {
      cashBalanceEl.textContent = `Balance: $${(currentUser.cash_balance || 0).toFixed(2)}`;
    }
  }
  
  function updateDashCoinPayoutUI() {
    const entry = parseInt(entrySelect?.value || 100);
    const playerCount = getSelectedPlayerCount();
    const prize = Math.round(entry * playerCount * 0.85);
    if (coinPayoutEl) coinPayoutEl.textContent = `Win: ${prize} coins (after 15% fee)`;
  }
  
  // Mode toggle handlers
  if (modeCoinBtn) {
    modeCoinBtn.addEventListener("click", () => {
      dashCashMode = false;
      modeCoinBtn.classList.add("active");
      modeCashBtn.classList.remove("active");
      if (coinControlsEl) coinControlsEl.style.display = "";
      if (cashControlsEl) cashControlsEl.style.display = "none";
    });
  }
  
  if (modeCashBtn) {
    modeCashBtn.addEventListener("click", () => {
      console.log('[SpeedDash] Cash mode button clicked');
      if (!currentUser) {
        alert("Please log in to play for cash.");
        return;
      }
      dashCashMode = true;
      console.log('[SpeedDash] dashCashMode set to:', dashCashMode);
      modeCashBtn.classList.add("active");
      modeCoinBtn.classList.remove("active");
      if (coinControlsEl) coinControlsEl.style.display = "none";
      if (cashControlsEl) cashControlsEl.style.display = "";
      updateDashCashUI();
    });
  }
  
  // Cash entry controls
  if (cashDownBtn) {
    cashDownBtn.addEventListener("click", () => {
      if (dashCashIndex > 0) {
        dashCashIndex--;
        updateDashCashUI();
      }
    });
  }
  
  if (cashUpBtn) {
    cashUpBtn.addEventListener("click", () => {
      if (dashCashIndex < DASH_CASH_ENTRIES.length - 1) {
        dashCashIndex++;
        updateDashCashUI();
      }
    });
  }
  
  // Update coin payout when entry changes
  if (entrySelect) {
    entrySelect.addEventListener("change", updateDashCoinPayoutUI);
    updateDashCoinPayoutUI();
  }

  // Coin wagers are hidden for now - default to cash mode UI
  updateDashCashUI();
  
  // Update payout display when player count changes
  const playersSelect = document.getElementById("dash-players");
  if (playersSelect) {
    playersSelect.addEventListener("change", () => {
      updateDashCashUI();
      updateDashCoinPayoutUI();
    });
  }

  // Only reset state if not already in an active game (prevents re-render wiping state)
  // Don't reset if "finished" - we want to keep the results visible!
  if (!speedDashState || speedDashState.status === "idle") {
    speedDashState = {
      lobbyId: null,
      participantId: null,
      myLane: null,
      distance: 100,
      entryFee: 100,
      maxPlayers: 2, // 2 or 3 player mode
      position: 0,
      participants: [],
      status: "idle", // idle, waiting, countdown, racing, finished
      lastClickTime: 0,
      clickCount: 0,
      fatigue: 0,
      // Cash mode
      isCashMode: false,
      cashEntry: null,
      // Provably Fair
      provablyFairId: null,
      serverSeedHash: null,
      serverSeed: null, // Revealed after game ends
      // Anti-cheat
      clickIntervals: [], // Track time between clicks
      suspicionScore: 0,
      isFlagged: false,
    };
  }
  const s = speedDashState; // Use consistent reference
  root.startPractice = () => {
    s.practice = true;
    s.status = 'practice';
    s.distance = Number(distanceSelect.value) || 100;
    s.position = 0;
    s.fatigue = 0;
    s.lastClickTime = performance.now();
    s.participants = [{ player_id: currentUser?.id, username: currentUser?.username || 'You', lane: 1, position: 0 }];
    lobbyEl.style.display = 'none';
    raceEl.style.display = 'block';
    countdownEl.style.display = 'none';
    clickZoneEl.style.display = 'block';
    clickZoneEl.style.pointerEvents = 'auto';
    clickZoneEl.onpointerdown = (event) => {
      if (s.status !== 'practice') return;
      event.preventDefault();
      const now = performance.now();
      const interval = now - s.lastClickTime;
      s.lastClickTime = now;
      const distance = (1.2 + Math.random() * 0.6) * Math.max(0.1, 1 - s.fatigue * 0.9);
      s.fatigue = Math.min(1, s.fatigue + (interval < 60 ? 0.15 : interval < 100 ? 0.1 : interval < 150 ? 0.06 : interval < 250 ? 0.03 : interval < 400 ? 0.01 : 0));
      s.position = Math.min(s.distance, s.position + distance);
      s.participants[0].position = s.position;
      if (s.position >= s.distance) {
        s.status = 'finished';
        resultEl.style.display = 'block';
        resultTextEl.textContent = 'Practice complete — no score submitted';
      }
      renderTrack();
    };
    let previous = performance.now();
    const practiceLoop = (now) => {
      if (speedDashState !== s || s.status !== 'practice') return;
      s.fatigue = Math.max(0, s.fatigue - (now - previous) * 0.00018);
      previous = now;
      renderTrack();
      speedDashAnimId = requestAnimationFrame(practiceLoop);
    };
    speedDashAnimId = requestAnimationFrame(practiceLoop);
  };

  // Global function for provably fair modal - reads from current state
  window.showProvablyFairModal = function() {
    const state = speedDashState;
    const isFinished = state.status === 'finished';
    showProvablyFairInfo(
      state.serverSeedHash,
      isFinished ? state.serverSeed : null,
      state.lobbyId
    );
  };

  function cleanupSubscription() {
    if (speedDashSubscription) {
      speedDashSubscription.unsubscribe();
      speedDashSubscription = null;
    }
    if (pollingInterval) {
      clearInterval(pollingInterval);
      pollingInterval = null;
    }
  }

  function renderTrack() {
    const s = speedDashState;
    const trackEl = document.getElementById("dash-track");
    if (!trackEl) return;

    const finishLine = s.distance;
    const me = s.participants.find(p => p.player_id === currentUser?.id);
    const myProgress = me ? Math.min(me.position / finishLine, 1) : 0;
    const metersToGo = Math.max(0, finishLine - (me?.position || 0));
    
    // Check if ANY player has finished (for finish line break effect)
    const anyoneFinished = s.participants.some(p => p.position >= finishLine);
    const winner = s.participants.find(p => p.position >= finishLine);

    // Lane colors - consistent for all players (based on lane number)
    const laneColors = {
      1: '#3b82f6', // Blue for lane 1
      2: '#ef4444', // Red for lane 2
      3: '#22c55e'  // Green for lane 3
    };

    // Helper function to render a runner body from behind
    function renderRunner(scale, shirtColor) {
      const w = Math.round(50 * scale);
      const h = Math.round(70 * scale);
      return `
        <div style="position:relative;width:${w}px;height:${h}px;">
          <div style="position:absolute;top:0;left:50%;transform:translateX(-50%);width:${20*scale}px;height:${20*scale}px;background:#d4a574;border-radius:50%;"></div>
          <div style="position:absolute;top:${2*scale}px;left:50%;transform:translateX(-50%);width:${16*scale}px;height:${10*scale}px;background:#4a3728;border-radius:50% 50% 0 0;"></div>
          <div style="position:absolute;top:${18*scale}px;left:50%;transform:translateX(-50%);width:${8*scale}px;height:${5*scale}px;background:#d4a574;"></div>
          <div style="position:absolute;top:${22*scale}px;left:50%;transform:translateX(-50%);width:${32*scale}px;height:${25*scale}px;background:${shirtColor};border-radius:${6*scale}px ${6*scale}px 0 0;"></div>
          <div style="position:absolute;top:${24*scale}px;left:${4*scale}px;width:${7*scale}px;height:${20*scale}px;background:#d4a574;border-radius:${3*scale}px;transform:rotate(-12deg);"></div>
          <div style="position:absolute;top:${24*scale}px;right:${4*scale}px;width:${7*scale}px;height:${20*scale}px;background:#d4a574;border-radius:${3*scale}px;transform:rotate(12deg);"></div>
          <div style="position:absolute;top:${45*scale}px;left:50%;transform:translateX(-50%);width:${28*scale}px;height:${14*scale}px;background:#222;border-radius:0 0 ${3*scale}px ${3*scale}px;"></div>
          <div style="position:absolute;top:${57*scale}px;left:${12*scale}px;width:${8*scale}px;height:${12*scale}px;background:#d4a574;border-radius:${2*scale}px;"></div>
          <div style="position:absolute;top:${57*scale}px;right:${12*scale}px;width:${8*scale}px;height:${12*scale}px;background:#d4a574;border-radius:${2*scale}px;"></div>
        </div>
      `;
    }

    // Animation offset for moving lane markers
    const markerOffset = (me?.position || 0) % 30;
    
    // Clean 2D track with trapezoid perspective (no broken 3D)
    let html = `
      <div style="position:relative;height:380px;overflow:hidden;border-radius:12px;background:linear-gradient(to bottom, #1a1a2e 0%, #16213e 100%);">
        
        <!-- Track surface using clip-path for clean perspective -->
        <svg style="position:absolute;bottom:0;left:0;width:100%;height:85%;" viewBox="0 0 100 100" preserveAspectRatio="none">
          <!-- Track background -->
          <polygon points="0,100 100,100 75,0 25,0" fill="url(#trackGrad)"/>
          
          <!-- Lane lines - 4 lines converging to vanishing point at top center -->
          <line x1="20" y1="100" x2="35" y2="0" stroke="white" stroke-width="0.3" opacity="0.8"/>
          <line x1="40" y1="100" x2="45" y2="0" stroke="white" stroke-width="0.3" opacity="0.8"/>
          <line x1="60" y1="100" x2="55" y2="0" stroke="white" stroke-width="0.3" opacity="0.8"/>
          <line x1="80" y1="100" x2="65" y2="0" stroke="white" stroke-width="0.3" opacity="0.8"/>
          
          <!-- Horizontal distance markers -->
          ${[15, 30, 45, 60, 75].map(y => {
            const width = 80 - y * 0.6;
            const x1 = 50 - width/2;
            const x2 = 50 + width/2;
            return `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="white" stroke-width="0.15" opacity="${0.3 + (1-y/100)*0.4}"/>`;
          }).join('')}
          
          <defs>
            <linearGradient id="trackGrad" x1="0%" y1="100%" x2="0%" y2="0%">
              <stop offset="0%" style="stop-color:#c44536"/>
              <stop offset="50%" style="stop-color:#a83328"/>
              <stop offset="100%" style="stop-color:#7a2419"/>
            </linearGradient>
          </defs>
        </svg>
        
        <!-- Finish line tape - rips open when ANYONE finishes -->
        ${anyoneFinished ? `
          <!-- Ripped tape effect - two pieces flying apart -->
          <div style="position:absolute;top:68%;left:5%;width:40%;height:18px;background:repeating-linear-gradient(90deg,#fff 0,#fff 6px,#111 6px,#111 12px);z-index:5;transform:rotate(-15deg) translateY(-20px);opacity:0.8;"></div>
          <div style="position:absolute;top:68%;right:5%;width:40%;height:18px;background:repeating-linear-gradient(90deg,#fff 0,#fff 6px,#111 6px,#111 12px);z-index:5;transform:rotate(15deg) translateY(-20px);opacity:0.8;"></div>
          <div style="position:absolute;top:62%;left:50%;transform:translateX(-50%);z-index:6;">
            <div style="font-size:1.1rem;color:#fff;font-weight:bold;background:linear-gradient(135deg,#22c55e,#16a34a);padding:8px 20px;border-radius:8px;box-shadow:0 4px 20px rgba(34,197,94,0.5);">🏆 ${winner?.username || 'WINNER'} wins!</div>
          </div>
        ` : `
          <!-- Normal tape approaching -->
          <div style="position:absolute;top:${15 + myProgress * 55}%;left:${22 - myProgress * 12}%;right:${22 - myProgress * 12}%;height:${4 + myProgress * 14}px;background:repeating-linear-gradient(90deg,#fff 0,#fff 6px,#111 6px,#111 12px);z-index:5;"></div>
          <div style="position:absolute;top:${11 + myProgress * 53}%;left:50%;transform:translateX(-50%);z-index:6;">
            <div style="font-size:${0.55 + myProgress * 0.4}rem;color:#fff;font-weight:bold;background:#7c3aed;padding:${2 + myProgress * 4}px ${8 + myProgress * 8}px;border-radius:4px;">FINISH</div>
          </div>
        `}
        
        <!-- HUD -->
        <div style="position:absolute;top:8px;right:8px;background:rgba(0,0,0,0.8);padding:6px 14px;border-radius:16px;color:#fff;font-size:0.9rem;">
          <span style="color:#4ade80;font-weight:bold;">${metersToGo.toFixed(0)}m</span> to go
        </div>
        <div style="position:absolute;top:8px;left:8px;background:rgba(0,0,0,0.8);padding:6px 14px;border-radius:16px;color:#fff;font-size:0.9rem;">
          <span style="color:#fbbf24;">⚡</span> <span style="font-weight:bold;">${(me?.position || 0).toFixed(0)}m</span>
        </div>
        <div style="position:absolute;top:44px;left:8px;background:${(() => {
          if (!me) return '#9ca3af';
          const ahead = s.participants.filter(p => p.player_id !== currentUser?.id && p.position > me.position).length;
          if (ahead === 0) return '#22c55e';
          if (ahead === 1) return '#f59e0b';
          return '#ef4444';
        })()};padding:4px 10px;border-radius:4px;color:#fff;font-size:0.75rem;font-weight:bold;">
          ${(() => {
            if (!me) return '?';
            const ahead = s.participants.filter(p => p.player_id !== currentUser?.id && p.position > me.position).length;
            return ahead === 0 ? '1st' : ahead === 1 ? '2nd' : '3rd';
          })()}
        </div>
        
        <!-- Stamina/Fatigue Bar -->
        <div style="position:absolute;top:44px;right:8px;background:rgba(0,0,0,0.8);padding:6px 10px;border-radius:8px;min-width:100px;" title="Stamina: Click too fast and you'll tire out! Pace yourself for maximum power.">
          <div style="color:#9ca3af;font-size:0.65rem;margin-bottom:3px;display:flex;justify-content:space-between;">
            <span>🏃 STAMINA</span>
            <span style="color:${s.fatigue > 0.3 ? '#ef4444' : '#22c55e'};">${Math.round((1 - s.fatigue) * 100)}%</span>
          </div>
          <div style="width:100%;height:8px;background:#374151;border-radius:4px;overflow:hidden;">
            <div style="width:${(1 - s.fatigue) * 100}%;height:100%;background:${s.fatigue > 0.3 ? (s.fatigue > 0.4 ? '#ef4444' : '#f59e0b') : '#22c55e'};transition:width 0.1s;"></div>
          </div>
        </div>
        <!-- Provably Fair Badge - clickable during game to show hash -->
        ${s.serverSeedHash ? `
        <div id="track-provably-fair-badge" style="position:absolute;bottom:8px;right:8px;z-index:100;cursor:pointer;">
          ${renderProvablyFairBadge(s.serverSeedHash, true)}
        </div>
        ` : ''}
    `;

    // Base position for runners (at bottom of visible track)
    const baseBottom = 5;
    const baseScale = 1.3;

    // Lane centers matching the SVG lanes (support 2 or 3 players)
    const maxPlayers = s.maxPlayers || 2;
    const laneCenter1 = maxPlayers === 3 ? 25 : 30; // Left lane
    const laneCenter2 = 50; // Middle lane (only used in 3-player mode)
    const laneCenter3 = maxPlayers === 3 ? 75 : 70; // Right lane
    
    // Simple function to get lane X from database lane value
    const getLaneX = (dbLane) => {
      if (maxPlayers === 3) {
        if (dbLane === 1) return laneCenter1;
        if (dbLane === 2) return laneCenter2;
        return laneCenter3;
      }
      return (dbLane === 2) ? laneCenter3 : laneCenter1;
    };

    // UNIFIED perspective function - works for ALL distances (negative = behind, positive = ahead)
    // This ensures completely smooth transitions with no jumps
    const getRunnerVisuals = (relativeDistance, laneX) => {
      // Calculate lane position that converges toward center (50) as runner gets further away
      // At bottom (close): full lane offset. At top (far): converges to center.
      const laneOffset = laneX - 50;
      
      if (relativeDistance <= -25) {
        // Very far behind - completely invisible
        return { bottom: baseBottom, scale: 0, xPercent: laneX, opacity: 0, zIndex: 0 };
      }
      
      if (relativeDistance < 0) {
        // Behind: smoothly fade in and scale up as they approach
        const progress = (relativeDistance + 25) / 25; // 0 at -25m, 1 at 0m
        const smoothProgress = progress * progress; // ease in
        return {
          bottom: baseBottom,
          scale: baseScale * smoothProgress,
          xPercent: laneX, // Stay in lane when behind/tied
          opacity: smoothProgress,
          zIndex: 11
        };
      }
      
      // 0 or ahead: smooth continuous movement up the track
      const maxDist = 100; // Full race distance
      const t = Math.min(relativeDistance / maxDist, 1);
      // Smooth curve for natural perspective
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // easeInOutQuad
      
      // X position must FOLLOW the lane lines' convergence toward center
      // SVG lane lines converge: lane 1 goes from 30% to 40%, lane 2 goes from 70% to 60%
      // So converge 50% toward center (50%) at max distance
      const xConverged = 50 + laneOffset * (1 - eased * 0.5);
      
      return {
        bottom: baseBottom + eased * 70, // Go much higher on track (up to 75% from bottom)
        scale: baseScale * (1 - eased * 0.7), // Scale down to ~0.4 at max distance
        xPercent: xConverged, // Follow lane line convergence
        opacity: Math.max(0.5, 1 - eased * 0.5), // Stay visible but fade slightly
        zIndex: Math.max(1, 9 - Math.floor(t * 8))
      };
    };

    // Render YOUR runner - use myLane from state (most reliable source)
    if (me) {
      const myLane = s.myLane || me.lane || 1;
      const laneX = getLaneX(myLane);
      const shirtColor = laneColors[myLane] || laneColors[1];

      html += `
        <div style="position:absolute;bottom:${baseBottom}%;left:${laneX}%;transform:translateX(-50%);z-index:10;">
          ${renderRunner(baseScale, shirtColor)}
        </div>
      `;
    }

    // Add opponent runners to the HTML with smooth positioning
    s.participants.forEach((p) => {
      const isMe = p.player_id === currentUser?.id;
      if (isMe) return;

      // Get opponent lane from their actual lane data
      const oppLane = p.lane || 2;
      const baseLaneX = getLaneX(oppLane);
      const shirtColor = laneColors[oppLane] || '#ef4444';

      // Use interpolated display position for smooth movement
      const oppPosition = p._displayPosition ?? p.position;
      const relativeToMe = me ? (oppPosition - me.position) : 0;
      const vis = getRunnerVisuals(relativeToMe, baseLaneX);

      if (vis.opacity <= 0.01 || vis.scale <= 0.05) return;

      // Use CSS transform for scaling to ensure smooth animation
      const scaleRatio = vis.scale / baseScale;
      
      html += `
        <div style="position:absolute;bottom:${vis.bottom}%;left:${vis.xPercent}%;transform:translateX(-50%) scale(${scaleRatio});transform-origin:center bottom;z-index:${vis.zIndex};opacity:${vis.opacity};">
          ${renderRunner(baseScale, shirtColor)}
          ${vis.scale >= 0.7 ? `
            <div style="text-align:center;font-size:0.55rem;color:#fff;background:${shirtColor}dd;padding:2px 6px;border-radius:6px;margin-top:2px;white-space:nowrap;">
              @${p.username || "OPP"}
            </div>
          ` : ''}
        </div>
      `;
    });

    html += `</div>`;
    trackEl.innerHTML = html;
    
    // Add click listener for provably fair badge
    const pfBadge = document.getElementById('track-provably-fair-badge');
    if (pfBadge) {
      pfBadge.onclick = function(e) {
        e.stopPropagation();
        const state = speedDashState;
        const isFinished = state.status === 'finished';
        window.showProvablyFairInfo(
          state.serverSeedHash,
          isFinished ? state.serverSeed : null,
          state.lobbyId
        );
      };
    }
  }

  async function findOrCreateLobby() {
    // Prevent double-clicks immediately
    if (findRaceBtn.disabled) return;
    findRaceBtn.disabled = true;
    findRaceBtn.textContent = "Joining...";

    if (!supabaseClient || !currentUser) {
      statusEl.textContent = "Please log in to race.";
      findRaceBtn.disabled = false;
      findRaceBtn.textContent = "Find Race";
      return;
    }

    // Check if player is banned before allowing them to play
    const canPlay = await checkBanBeforeGame('speed_dash');
    if (!canPlay) {
      findRaceBtn.disabled = false;
      findRaceBtn.textContent = "Find Race";
      return;
    }

    const s = speedDashState;
    
    // Already in a race? Check if it's actually still valid
    if (s.status === "waiting" || s.status === "racing") {
      // Check if our participation still exists in DB
      const { data: myParticipation } = await supabaseClient
        .from("race_participants")
        .select("id")
        .eq("player_id", currentUser.id)
        .limit(1);
      
      if (myParticipation && myParticipation.length > 0) {
        statusEl.textContent = "Already in a race! Click Cancel to leave.";
        findRaceBtn.disabled = false;
        findRaceBtn.textContent = "Find Race";
        return;
      } else {
        // Our participation was cleaned up, reset state
        console.log('[SpeedDash] Stale state detected, resetting...');
        s.status = "idle";
        s.lobbyId = null;
        s.participantId = null;
      }
    }

    s.distance = parseInt(distanceSelect.value);
    s.isCashMode = dashCashMode;
    
    // Get player count from selector
    const playersSelect = document.getElementById("dash-players");
    s.maxPlayers = playersSelect ? parseInt(playersSelect.value) : 2;
    
    console.log('[SpeedDash] Find Race clicked - dashCashMode:', dashCashMode, 'maxPlayers:', s.maxPlayers, 'dashCashIndex:', dashCashIndex);
    
    if (dashCashMode) {
      s.cashEntry = DASH_CASH_ENTRIES[dashCashIndex];
      s.entryFee = 0; // Not using coins
      
      if ((currentUser.cash_balance || 0) < s.cashEntry) {
        statusEl.textContent = `Not enough cash. Need $${s.cashEntry.toFixed(2)}`;
        findRaceBtn.disabled = false;
        findRaceBtn.textContent = "Find Race";
        return;
      }
    } else {
      s.entryFee = parseInt(entrySelect.value);
      s.cashEntry = null;
      
      if ((currentUser.coin_balance || 0) < s.entryFee) {
        statusEl.textContent = "Not enough coins for entry fee.";
        findRaceBtn.disabled = false;
        findRaceBtn.textContent = "Find Race";
        return;
      }
    }

    statusEl.textContent = "Finding a race...";
    const currency = dashCashMode ? "CASH" : "COIN";
    const entryAmount = dashCashMode ? s.cashEntry : s.entryFee;
    if (debugEl) debugEl.textContent = `state=${s.status}, distance=${s.distance}, entry=${entryAmount} ${currency}`;

    try {
      const { data: joinData, error: joinError } = await supabaseClient.rpc('rpc_join_race', {
        p_distance: s.distance,
        p_entry_fee: entryAmount,
        p_currency: currency,
        p_max_players: s.maxPlayers,
      });
      if (joinError) throw joinError;
      const lobby = joinData?.lobby;
      const myParticipant = joinData?.participant;
      if (!lobby || !myParticipant) throw new Error('Race entry failed');

      s.lobbyId = lobby.id;
      s.participantId = myParticipant.id;
      s.myLane = myParticipant.lane;
      s.maxPlayers = lobby.max_players || s.maxPlayers;
      s.isCashMode = lobby.currency === 'CASH';
      s.cashEntry = s.isCashMode ? parseFloat(lobby.entry_fee) : null;
      s.entryFee = s.isCashMode ? 0 : parseInt(lobby.entry_fee);

      try {
        const pfGame = await ProvablyFair.createGame('speed_dash', lobby.id, currentUser.id);
        if (pfGame) {
          s.provablyFairId = pfGame.id;
          s.serverSeedHash = pfGame.serverSeedHash;
          s.serverSeed = pfGame.serverSeed;
        }
      } catch (pfErr) {
        console.warn('[ProvablyFair] Could not create record:', pfErr);
      }

      const { data: participants } = await supabaseClient
        .from('race_participants')
        .select('id, lobby_id, lane, player_id, username, position, finished_at')
        .eq('lobby_id', lobby.id)
        .order('lane');
      const combined = participants || [myParticipant];
      s.participants = combined;
      s.status = 'waiting';
      await loadCurrentUser();
      updateBalanceDisplay();

      // Show waiting UI FIRST (before updateWaitingUI which might start countdown)
      // Use fresh DOM refs in case render() was called during adjustCurrentUserCoins
      try {
        const freshLobbyEl = document.getElementById("speed-dash-lobby");
        const freshWaitingEl = document.getElementById("dash-waiting");
        const freshFindRaceBtn = document.getElementById("dash-find-race");
        const freshStatusEl = document.getElementById("dash-status");
        const freshDebugEl = document.getElementById("dash-debug");
        
        
        if (freshLobbyEl) {
          const h3 = freshLobbyEl.querySelector("h3");
          const p = freshLobbyEl.querySelector("p");
          if (h3) h3.style.display = "none";
          if (p) p.style.display = "none";
        }
        // Hide distance/entry selects and mode toggle
        const distEl = document.getElementById("dash-distance");
        const entryEl = document.getElementById("dash-entry");
        const modeToggleEl = freshLobbyEl?.querySelector(".mode-toggle");
        const coinCtrlEl = document.getElementById("dash-coin-controls");
        const cashCtrlEl = document.getElementById("dash-cash-controls");
        if (distEl && distEl.parentElement) distEl.parentElement.style.display = "none";
        if (entryEl && entryEl.parentElement) entryEl.parentElement.style.display = "none";
        if (modeToggleEl) modeToggleEl.style.display = "none";
        if (coinCtrlEl) coinCtrlEl.style.display = "none";
        if (cashCtrlEl) cashCtrlEl.style.display = "none";
        if (freshFindRaceBtn) freshFindRaceBtn.style.display = "none";
        if (freshStatusEl) freshStatusEl.textContent = "";
        if (freshWaitingEl) freshWaitingEl.style.display = "block";
        if (freshDebugEl) freshDebugEl.textContent = `state=waiting, lobby=${s.lobbyId}, players=${combined.length}`;
        
        // Show what we're looking for
        const matchInfoEl = document.getElementById("dash-match-info");
        if (matchInfoEl) {
          const entryLabel = s.isCashMode ? `$${s.cashEntry?.toFixed(2)} CASH` : `${s.entryFee} COINS`;
          matchInfoEl.innerHTML = `Looking for: <strong>${s.distance}m</strong> race • <strong>${entryLabel}</strong>`;
        }
        
      } catch (uiErr) {
        console.error("[SpeedDash] Error showing waiting UI:", uiErr);
      }

      // Now update UI (may trigger countdown if 2 players)
      updateWaitingUI();

      // Subscribe to lobby and participants for updates
      subscribeToLobby(lobby.id);

    } catch (err) {
      console.error("Join race error:", err);
      statusEl.textContent = "Failed to join race: " + (err.message || err);
      findRaceBtn.disabled = false;
      findRaceBtn.textContent = "Find Race";
      findRaceBtn.style.display = "";
      s.status = "idle";
    }
  }

  let pollingInterval = null;

  function subscribeToLobby(lobbyId) {
    cleanupSubscription();

    // Ultra-fast polling for near real-time opponent updates
    pollingInterval = setInterval(() => {
      pollLobbyState(lobbyId);
    }, 50); // Poll every 50ms (20 times per second)

    // Initial load
    pollLobbyState(lobbyId);
  }

  async function pollLobbyState(lobbyId) {
    const s = speedDashState;
    if (!s.lobbyId || s.status === "finished") {
      if (pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
      }
      return;
    }

    try {
      // Load lobby status
      const { data: lobby } = await supabaseClient
        .from("race_lobbies")
        .select("*")
        .eq("id", lobbyId)
        .single();

      if (lobby && lobby.status !== "waiting" && s.status === "waiting") {
        handleLobbyUpdate(lobby);
      }

      // Load participants
      const { data: participants } = await supabaseClient
        .from("race_participants")
        .select("*")
        .eq("lobby_id", lobbyId)
        .order("lane");

      if (participants) {
        // Smooth opponent position updates by interpolating toward target
        participants.forEach(newP => {
          const oldP = s.participants.find(p => p.id === newP.id);
          if (oldP && newP.player_id !== currentUser?.id) {
            // Store target position, keep current display position
            newP._targetPosition = newP.position;
            newP._displayPosition = oldP._displayPosition ?? oldP.position;
          } else {
            newP._targetPosition = newP.position;
            newP._displayPosition = newP.position;
          }
        });
        s.participants = participants;
        if (debugEl) debugEl.textContent = `state=${s.status}, players=${participants.length}`;
        
        if (s.status === "waiting") {
          updateWaitingUI();
        } else if (s.status === "racing") {
          renderTrack();
          checkForWinner();
        }
      }
    } catch (e) {
      console.error("Polling error:", e);
    }
  }

  function cleanupPolling() {
    if (pollingInterval) {
      clearInterval(pollingInterval);
      pollingInterval = null;
    }
  }

  function handleParticipantUpdate(payload) {
    const s = speedDashState;
    
    if (payload.eventType === "INSERT") {
      const exists = s.participants.find(p => p.id === payload.new.id);
      if (!exists) {
        s.participants.push(payload.new);
      }
    } else if (payload.eventType === "UPDATE") {
      const idx = s.participants.findIndex(p => p.id === payload.new.id);
      if (idx >= 0) {
        s.participants[idx] = payload.new;
      }
    } else if (payload.eventType === "DELETE") {
      s.participants = s.participants.filter(p => p.id !== payload.old.id);
    }

    if (s.status === "waiting") {
      updateWaitingUI();
    } else if (s.status === "racing") {
      renderTrack();
      checkForWinner();
    }
  }

  function handleLobbyUpdate(lobby) {
    const s = speedDashState;
    
    if (lobby.status === "countdown" && s.status === "waiting") {
      s.status = "countdown";
      // Use the synced countdown start time from database
      startCountdown(lobby.countdown_started_at);
    } else if (lobby.status === "complete" && s.status !== "finished") {
      s.status = "finished";
      showResult(lobby.winner_id);
    }
  }

  function updateWaitingUI() {
    const s = speedDashState;
    const count = s.participants.length;
    const maxPlayers = s.maxPlayers || 2;
    
    // Use fresh DOM references (in case render() was called)
    const playerCountEl = document.getElementById("dash-player-count");
    const listEl = document.getElementById("dash-player-list");
    const debugEl = document.getElementById("dash-debug");
    
    if (playerCountEl) playerCountEl.textContent = `${count} / ${maxPlayers}`;

    // Show who's in the lobby
    const playerList = s.participants.map(p => {
      const isMe = p.player_id === currentUser?.id;
      return isMe ? `<strong>YOU</strong>` : `@${p.username || "Player"}`;
    }).join(" vs ");
    
    if (listEl) {
      listEl.innerHTML = playerList || "Waiting...";
    }
    if (debugEl) {
      debugEl.textContent = `state=${s.status}, players=${count}/${maxPlayers}`;
    }

    // Ask the server to start a synchronized countdown once the lobby fills.
    if (count >= maxPlayers && (s.status === "waiting" || s.status === "idle")) {
      s.status = "countdown";
      supabaseClient.rpc('rpc_race_ready', { p_lobby_id: s.lobbyId }).then(({ data, error }) => {
        if (error) {
          console.error(error);
          s.status = 'waiting';
          return;
        }
        startCountdown(data?.countdown_started_at);
      });
    }
  }

  function startCountdown(countdownStartTime) {
    const s = speedDashState;
    
    // Calculate how much time has passed since countdown started (for sync)
    const startTime = countdownStartTime ? new Date(countdownStartTime).getTime() : Date.now();
    const elapsed = Date.now() - startTime;
    const totalCountdownMs = 4000; // 3 seconds + 1 second for "GO!"
    const remainingMs = Math.max(0, totalCountdownMs - elapsed);
    
    // Use fresh DOM references (in case render() was called)
    const lobbyEl = document.getElementById("speed-dash-lobby");
    const raceEl = document.getElementById("speed-dash-race");
    const countdownEl = document.getElementById("dash-countdown");
    const clickZoneEl = document.getElementById("dash-click-zone");
    
    try {
      lobbyEl.style.display = "none";
      raceEl.style.display = "block";
      unlockGameArea();
      countdownEl.style.display = "block";
      countdownEl.style.color = "#fff";
      clickZoneEl.style.pointerEvents = "none";
      clickZoneEl.style.opacity = "0.5";

      renderTrack();

      // Calculate which count to show based on remaining time
      const showCount = () => {
        const now = Date.now();
        const elapsedSinceStart = now - startTime;
        const remaining = totalCountdownMs - elapsedSinceStart;
        
        if (remaining > 3000) {
          countdownEl.textContent = "3";
        } else if (remaining > 2000) {
          countdownEl.textContent = "2";
        } else if (remaining > 1000) {
          countdownEl.textContent = "1";
        } else if (remaining > 0) {
          countdownEl.textContent = "GO!";
          countdownEl.style.color = "#22c55e";
        } else {
          clearInterval(countdownInterval);
          countdownEl.style.display = "none";
          beginRacing();
          return;
        }
      };
      
      showCount(); // Show immediately
      const countdownInterval = setInterval(showCount, 100); // Update every 100ms for accuracy
      
    } catch (err) {
      console.error("[SpeedDash] startCountdown error:", err);
    }
  }

  async function beginRacing() {
    const s = speedDashState;
    s.status = "racing";
    s.lastClickTime = Date.now();
    s.clickCount = 0;
    s.fatigue = 0;

    // Use fresh DOM ref and re-attach click handler
    const clickZoneEl = document.getElementById("dash-click-zone");
    if (clickZoneEl) {
      clickZoneEl.style.pointerEvents = "auto";
      clickZoneEl.style.opacity = "1";
      // Re-attach click handler (in case DOM was replaced)
      clickZoneEl.onclick = handleClick;
    }

    // Ask the server to mark the race live.
    const { data: raceLobby, error: beginError } = await supabaseClient.rpc('rpc_race_begin', { p_lobby_id: s.lobbyId });
    if (beginError) {
      console.error(beginError);
      s.status = 'waiting';
      return;
    }
    if (raceLobby?.started_at) s.startedAt = raceLobby.started_at;

    // Start animation loop
    speedDashAnimId = requestAnimationFrame(raceLoop);
  }

  function raceLoop() {
    const s = speedDashState;
    if (s.status !== "racing") return;

    // Fatigue recovery (very slow - only 0.3% per frame, ~18% per second at 60fps)
    s.fatigue = Math.max(0, s.fatigue - 0.003);

    // Smoothly interpolate opponent positions toward their targets
    s.participants.forEach(p => {
      if (p.player_id !== currentUser?.id && p._targetPosition !== undefined) {
        const target = p._targetPosition;
        const current = p._displayPosition ?? p.position;
        // Lerp 20% toward target each frame for faster catch-up
        p._displayPosition = current + (target - current) * 0.2;
      }
    });

    renderTrack();
    speedDashAnimId = requestAnimationFrame(raceLoop);
  }

  // Anti-cheat: Calculate standard deviation of click intervals
  function calculateClickVariance(intervals) {
    if (intervals.length < 5) return { mean: 0, stdDev: 100, cv: 1 }; // Not enough data
    
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const squaredDiffs = intervals.map(x => Math.pow(x - mean, 2));
    const variance = squaredDiffs.reduce((a, b) => a + b, 0) / intervals.length;
    const stdDev = Math.sqrt(variance);
    const cv = stdDev / mean; // Coefficient of variation (lower = more robotic)
    
    return { mean, stdDev, cv };
  }

  // Anti-cheat: Log suspicious activity for admin review
  async function logSuspiciousActivity(playerId, username, reason, data) {
    console.warn(`[ANTI-CHEAT] Suspicious activity: ${username} - ${reason}`, data);
    
    try {
      // Log to database for admin review
      await supabaseClient.from('cheat_logs').insert({
        player_id: playerId,
        username: username,
        reason: reason,
        data: JSON.stringify(data),
        lobby_id: speedDashState.lobbyId,
        ip_address: null, // Would need server-side to get real IP
        created_at: new Date().toISOString()
      });
    } catch (e) {
      console.error('[ANTI-CHEAT] Could not log:', e);
    }
  }

  async function handleClick() {
    const s = speedDashState;
    if (s.status !== "racing") return;
    
    // If already flagged as cheater, severely penalize
    if (s.isFlagged) {
      // Cheater gets almost no distance - essentially frozen
      s.position += 0.01;
      return;
    }

    const now = Date.now();
    const timeSinceLastClick = now - s.lastClickTime;
    
    // Track click intervals for variance analysis (skip first click)
    if (s.lastClickTime > 0 && timeSinceLastClick > 0 && timeSinceLastClick < 1000) {
      s.clickIntervals.push(timeSinceLastClick);
      
      // Keep only last 20 intervals for analysis
      if (s.clickIntervals.length > 20) {
        s.clickIntervals.shift();
      }
      
      // Analyze click pattern after enough data
      if (s.clickIntervals.length >= 10) {
        const { mean, stdDev, cv } = calculateClickVariance(s.clickIntervals);
        
        // DETECTION RULES:
        // 1. Coefficient of variation < 0.1 = extremely consistent (bot-like)
        // 2. Mean interval < 50ms = impossibly fast
        // 3. StdDev < 5ms with fast clicking = robotic precision
        
        if (cv < 0.08 && mean < 150) {
          // Extremely robotic pattern - high confidence bot
          s.suspicionScore += 30;
        } else if (cv < 0.12 && mean < 120) {
          // Very consistent fast clicking
          s.suspicionScore += 15;
        } else if (stdDev < 8 && mean < 100) {
          // Impossibly precise timing
          s.suspicionScore += 20;
        } else if (mean < 40) {
          // Superhuman speed (>25 clicks/sec)
          s.suspicionScore += 25;
        }
        
        // Natural human clicking reduces suspicion
        if (cv > 0.25 && stdDev > 20) {
          s.suspicionScore = Math.max(0, s.suspicionScore - 2);
        }
        
        // FLAG THRESHOLD: suspicion score > 50
        if (s.suspicionScore >= 50 && !s.isFlagged) {
          s.isFlagged = true;
          logSuspiciousActivity(currentUser.id, currentUser.username, 'BOT_DETECTED', {
            clickIntervals: s.clickIntervals,
            mean: mean.toFixed(2),
            stdDev: stdDev.toFixed(2),
            cv: cv.toFixed(3),
            suspicionScore: s.suspicionScore,
            clickCount: s.clickCount
          });
          
          // Show warning to the cheater
          const warning = document.createElement('div');
          warning.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:#dc2626;color:white;padding:20px 40px;border-radius:12px;z-index:9999;font-weight:bold;text-align:center;';
          warning.innerHTML = '⚠️ Unusual Activity Detected<br><span style="font-size:0.8em;font-weight:normal;">Your clicking pattern has been flagged for review.</span>';
          document.body.appendChild(warning);
          setTimeout(() => warning.remove(), 3000);
        }
      }
    }
    
    s.lastClickTime = now;

    const { data: click, error: clickError } = await supabaseClient.rpc('rpc_race_click', { p_lobby_id: s.lobbyId });
    if (clickError) {
      console.error(clickError);
      return;
    }
    if (!click?.accepted) return;

    s.clickCount++;
    s.position = Number(click.position) || s.position;
    s.fatigue = Number(click.fatigue) || 0;
    if (click.winner_id) s.finishedWinnerId = click.winner_id;

    const myParticipant = s.participants.find(p => p.player_id === currentUser?.id);
    if (myParticipant) myParticipant.position = s.position;

    renderTrack();
    if (click.finished || s.position >= s.distance) finishRace();
  }

  async function finishRace() {
    const s = speedDashState;
    if (s.status === "finished") return;
    s.status = "finished";

    // Use fresh DOM ref
    const clickZoneEl = document.getElementById("dash-click-zone");
    if (clickZoneEl) {
      clickZoneEl.style.pointerEvents = "none";
      clickZoneEl.style.opacity = "0.5";
    }

    if (speedDashAnimId) {
      cancelAnimationFrame(speedDashAnimId);
      speedDashAnimId = null;
    }

    showResult(s.finishedWinnerId || currentUser.id);
  }

  function checkForWinner() {
    const s = speedDashState;
    const winner = s.participants.find(p => p.position >= s.distance && p.finished_at);
    if (winner && s.status !== "finished") {
      s.status = "finished";
      showResult(winner.player_id);
    }
  }

  async function showResult(winnerId) {
    const s = speedDashState;
    s.status = 'finished';
    const clickZoneEl = document.getElementById('dash-click-zone');
    const resultEl = document.getElementById('dash-result');
    const resultTextEl = document.getElementById('dash-result-text');
    const playAgainBtn = document.getElementById('dash-play-again');
    if (clickZoneEl) clickZoneEl.style.display = 'none';
    if (speedDashAnimId) {
      cancelAnimationFrame(speedDashAnimId);
      speedDashAnimId = null;
    }
    cleanupSubscription();

    if (s.provablyFairId) {
      try { await ProvablyFair.revealGame(s.provablyFairId); } catch (e) { console.warn(e); }
    }

    if (resultTextEl) {
      const fairBadge = s.serverSeedHash
        ? `<br><div style="margin-top:0.5rem;cursor:pointer;" onclick="showProvablyFairInfo('${s.serverSeedHash}', '${s.serverSeed}', '${s.lobbyId}')">${renderProvablyFairBadge(s.serverSeedHash, true)}</div>`
        : '';
      resultTextEl.innerHTML = `<span style="color:#22c55e;font-size:2rem;">Race complete</span><br><span style="font-size:1.1rem;color:#cbd5e1;">Open Tournament Results to reveal your result.</span>${fairBadge}`;
    }
    if (resultEl) resultEl.style.display = 'block';
    setTimeout(() => { if (playAgainBtn) playAgainBtn.style.display = 'block'; }, 3000);
  }

  async function showResultLegacy(winnerId) {
    return;
    const s = speedDashState;
    s.status = "finished";

    // Use fresh DOM refs
    const clickZoneEl = document.getElementById("dash-click-zone");
    const resultEl = document.getElementById("dash-result");
    const resultTextEl = document.getElementById("dash-result-text");
    const playAgainBtn = document.getElementById("dash-play-again");
    const trackBadge = document.getElementById("track-provably-fair-badge");

    if (clickZoneEl) clickZoneEl.style.display = "none";
    
    // Hide the track badge - we'll show the one in results instead
    if (trackBadge) trackBadge.style.display = "none";
    
    // Hide play again button initially
    if (playAgainBtn) playAgainBtn.style.display = "none";

    if (speedDashAnimId) {
      cancelAnimationFrame(speedDashAnimId);
      speedDashAnimId = null;
    }
    cleanupSubscription();

    const isWinner = winnerId === currentUser?.id;
    const isCash = s.isCashMode;
    const entryAmount = isCash ? s.cashEntry : s.entryFee;
    const prize = isCash 
      ? (s.cashEntry * s.participants.length * 0.85).toFixed(2)
      : Math.floor(s.entryFee * s.participants.length * 0.85);
    const prizeLabel = isCash ? `$${prize}` : `${prize} coins`;
    const lossLabel = isCash ? `$${s.cashEntry.toFixed(2)}` : `${s.entryFee} coins`;

    // Reveal Provably Fair seed
    if (s.provablyFairId) {
      try {
        await ProvablyFair.revealGame(s.provablyFairId);
        console.log('[ProvablyFair] Game revealed');
      } catch (pfErr) {
        console.warn('[ProvablyFair] Could not reveal game:', pfErr);
      }
    }

    console.log('[SpeedDash] Race finished - isWinner:', isWinner, 'isCash:', isCash, 'prize:', prize, 'entryAmount:', entryAmount);
    
    if (isWinner) {
      // Credit prize
      if (isCash) {
        const cashPrize = parseFloat(prize);
        
        // Fetch CURRENT balance from DB (local value might be stale from render)
        const { data: currentProfile } = await supabaseClient
          .from("profiles")
          .select("cash_balance")
          .eq("id", currentUser.id)
          .single();
        const actualOldBalance = currentProfile?.cash_balance || 0;
        const newBalance = actualOldBalance + cashPrize;
        
        console.log('[SpeedDash] Cash payout - prize:', cashPrize, 'oldFromDB:', actualOldBalance, 'new:', newBalance);
        const { data: payoutData, error: cashErr } = await supabaseClient
          .from("profiles")
          .update({ cash_balance: newBalance })
          .eq("id", currentUser.id)
          .select("cash_balance")
          .single();
        if (cashErr) {
          console.error('[SpeedDash] Cash payout error:', cashErr);
        } else {
          console.log('[SpeedDash] Cash payout success:', payoutData);
          currentUser.cash_balance = payoutData?.cash_balance ?? newBalance;
          updateBalanceDisplay();
          
          // Record fee to fees_ledger for house accounting
          const totalEntry = s.cashEntry * s.participants.length;
          const feeAmount = totalEntry * 0.15;
          console.log('[SpeedDash] Recording fee:', { totalEntry, feeAmount, cashPrize, lobbyId: s.lobbyId });
          
          const { data: feeData, error: feeErr } = await supabaseClient.from("fees_ledger").insert({
            race_lobby_id: s.lobbyId,
            game_id: "speed-dash",
            total_entry: totalEntry,
            fee_amount: feeAmount,
            payout_amount: cashPrize,
            winner_id: currentUser.id,
            currency: "CASH"
          }).select();
          
          if (feeErr) {
            console.error('[SpeedDash] Failed to record fee:', feeErr.code, feeErr.message);
          } else {
            console.log('[SpeedDash] Fee recorded! House gets: $' + feeAmount.toFixed(2));
          }
          
          // Pay the fee to the house account
          const HOUSE_ACCOUNT_ID = "1a2b3c4d-5e6f-7081-9203-4b5c6d7e8f90";
          const { data: houseProfile } = await supabaseClient
            .from("profiles")
            .select("cash_balance")
            .eq("id", HOUSE_ACCOUNT_ID)
            .single();
          
          if (houseProfile) {
            const newHouseBalance = (houseProfile.cash_balance || 0) + feeAmount;
            const { error: houseErr } = await supabaseClient
              .from("profiles")
              .update({ cash_balance: newHouseBalance })
              .eq("id", HOUSE_ACCOUNT_ID);
            
            if (houseErr) {
              console.error('[SpeedDash] Failed to pay house:', houseErr.message);
            } else {
              console.log('[SpeedDash] House paid: $' + feeAmount.toFixed(2) + ' (new balance: $' + newHouseBalance.toFixed(2) + ')');
            }
          }
        }
      } else {
        await adjustCurrentUserCoinsNoRender(parseInt(prize));
        updateBalanceDisplay();
        
        // Record fee to fees_ledger for house accounting (coins)
        const totalEntry = s.entryFee * s.participants.length;
        const feeAmount = Math.round(totalEntry * 0.15);
        const { error: feeErr } = await supabaseClient.from("fees_ledger").insert({
          race_lobby_id: s.lobbyId,
          game_id: "speed-dash",
          total_entry: totalEntry,
          fee_amount: feeAmount,
          payout_amount: parseInt(prize),
          winner_id: currentUser.id,
          currency: "COIN"
        });
        if (feeErr) {
          console.error('[SpeedDash] Failed to record coin fee:', feeErr.code, feeErr.message);
        } else {
          console.log('[SpeedDash] Coin fee recorded! House gets:', feeAmount, 'coins');
        }
        
        // Pay the coin fee to the house account
        const HOUSE_ACCOUNT_ID = "1a2b3c4d-5e6f-7081-9203-4b5c6d7e8f90";
        const { data: houseProfile } = await supabaseClient
          .from("profiles")
          .select("coin_balance")
          .eq("id", HOUSE_ACCOUNT_ID)
          .single();
        
        if (houseProfile) {
          const newHouseBalance = (houseProfile.coin_balance || 0) + feeAmount;
          await supabaseClient
            .from("profiles")
            .update({ coin_balance: newHouseBalance })
            .eq("id", HOUSE_ACCOUNT_ID);
          console.log('[SpeedDash] House paid:', feeAmount, 'coins');
        }
      }
      if (resultTextEl) resultTextEl.innerHTML = `
        <span style="color:#22c55e;font-size:2rem;">🏆 YOU WON!</span><br>
        <span style="font-size:1.2rem;color:#4ade80;">+${prizeLabel}</span>
        ${s.serverSeedHash ? `<br><div style="margin-top:0.5rem;cursor:pointer;" onclick="showProvablyFairInfo('${s.serverSeedHash}', '${s.serverSeed}', '${s.lobbyId}')">${renderProvablyFairBadge(s.serverSeedHash, true)}</div>` : ''}
      `;
    } else {
      const winner = s.participants.find(p => p.player_id === winnerId);
      if (resultTextEl) resultTextEl.innerHTML = `
        <span style="color:#ef4444;font-size:2rem;">😢 YOU LOST</span><br>
        <span style="font-size:1.2rem;color:#f87171;">-${lossLabel}</span><br>
        <span style="color:#9ca3af;font-size:0.9rem;">@${winner?.username || "Opponent"} won</span>
        ${s.serverSeedHash ? `<br><div style="margin-top:0.5rem;cursor:pointer;" onclick="showProvablyFairInfo('${s.serverSeedHash}', '${s.serverSeed}', '${s.lobbyId}')">${renderProvablyFairBadge(s.serverSeedHash, true)}</div>` : ''}
      `;
    }
    
    // Show result immediately but delay the Play Again button by 3 seconds
    if (resultEl) resultEl.style.display = "block";
    
    setTimeout(() => {
      if (playAgainBtn) {
        playAgainBtn.style.display = "block";
      }
    }, 3000);
  }

  async function cancelRace() {
    const s = speedDashState;
    
    try {
      if (s.lobbyId) {
        const { error } = await supabaseClient.rpc('rpc_race_cancel', { p_lobby_id: s.lobbyId });
        if (error) throw error;
      }
      await loadCurrentUser();
    } catch (err) {
      console.error("Error cancelling race:", err);
    }

    cleanupSubscription();
    resetUI();
  }

  function resetUI() {
    speedDashState = {
      lobbyId: null,
      participantId: null,
      myLane: null,
      distance: 100,
      entryFee: 100,
      maxPlayers: 2,
      position: 0,
      participants: [],
      status: "idle",
      lastClickTime: 0,
      clickCount: 0,
      fatigue: 0,
    };

    lobbyEl.style.display = "block";
    lobbyEl.querySelector("h3").style.display = "";
    lobbyEl.querySelector("p").style.display = "";
    distanceSelect.parentElement.style.display = "";
    entrySelect.parentElement.style.display = "";
    findRaceBtn.style.display = "";
    findRaceBtn.disabled = false;
    findRaceBtn.textContent = "Find Race";
    waitingEl.style.display = "none";
    statusEl.textContent = "";

    raceEl.style.display = "none";
    resultEl.style.display = "none";
    clickZoneEl.style.display = "";
    clickZoneEl.style.pointerEvents = "auto";
    clickZoneEl.style.opacity = "1";
  }

  // Event listeners
  findRaceBtn.addEventListener("click", findOrCreateLobby);
  cancelBtn.addEventListener("click", cancelRace);
  clickZoneEl.addEventListener("click", handleClick);
  clickZoneEl.addEventListener("touchstart", (e) => {
    e.preventDefault();
    handleClick();
  });
  playAgainBtn.addEventListener("click", () => {
    // Preserve cash mode state before reset
    const wasCashMode = speedDashState?.isCashMode || dashCashMode;
    
    cleanupSubscription();
    resetUI();
    
    // Restore cash mode if it was active
    if (wasCashMode) {
      dashCashMode = true;
      const modeCoinBtn = document.getElementById("dash-mode-coin");
      const modeCashBtn = document.getElementById("dash-mode-cash");
      const coinControlsEl = document.getElementById("dash-coin-controls");
      const cashControlsEl = document.getElementById("dash-cash-controls");
      
      if (modeCashBtn) modeCashBtn.classList.add("active");
      if (modeCoinBtn) modeCoinBtn.classList.remove("active");
      if (coinControlsEl) coinControlsEl.style.display = "none";
      if (cashControlsEl) cashControlsEl.style.display = "";
      updateDashCashUI();
    }
  });
}

// --- Init ---
const appLoader = document.getElementById('app-loader');
void loadCurrentUser().finally(() => {
  window.setTimeout(() => appLoader?.classList.add('app-loader--hidden'), 350);
});

// Collapse the account card to just the balance once the page scrolls.
const topbarEl = document.querySelector(".topbar");
if (topbarEl) {
  const syncTopbar = () => topbarEl.classList.remove("topbar--compact");
  window.addEventListener("scroll", syncTopbar, { passive: true });
  window.addEventListener("resize", syncTopbar);
  syncTopbar();
}

// Logo click → home
const homeLogo = document.querySelector(".logo");
if (homeLogo) {
  homeLogo.style.cursor = "pointer";
  homeLogo.addEventListener("click", () => {
    currentGameId = null;
    currentView = "hub";
    stopAllGames();
    render();
  });
}

function updateFullscreenUI() {
  const btn = document.getElementById("game-fullscreen-toggle");
  const shell = document.getElementById("game-shell");
  const isFullscreen = document.fullscreenElement || (shell && shell.classList.contains("game-shell--fake-fullscreen"));

  if (btn) {
    if (isFullscreen) {
      btn.setAttribute("aria-label", "Exit full screen");
      btn.setAttribute("title", "Exit full screen");
    } else {
      btn.setAttribute("aria-label", "Enter full screen");
      btn.setAttribute("title", "Enter full screen");
    }
  }

  const cards = document.querySelectorAll('[data-leaderboard-card="true"]');
  cards.forEach((card) => {
    card.style.display = isFullscreen ? "none" : "";
  });
}

document.addEventListener("fullscreenchange", updateFullscreenUI);

// Removed debug hotkey now that Operator Dashboard exists.
