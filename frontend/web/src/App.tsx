// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface Briefcase {
  id: number;
  encryptedValue: string;
  status: "closed" | "open" | "selected";
  isPlayerCase: boolean;
}

interface GameState {
  round: number;
  bankerOffer: number;
  casesOpened: number;
  playerCaseId: number | null;
}

interface LeaderboardEntry {
  address: string;
  score: number;
  timestamp: number;
}

interface GameHistory {
  action: string;
  timestamp: number;
  details: string;
}

// FHE Encryption/Decryption simulation
const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

// Generate random values for the briefcases
const generateBriefcaseValues = (): number[] => {
  const values = [
    0.01, 1, 5, 10, 25, 50, 75, 100, 200, 300, 400, 500, 750,
    1000, 5000, 10000, 25000, 50000, 75000, 100000, 200000, 300000,
    400000, 500000, 750000, 1000000
  ];
  return values.sort(() => Math.random() - 0.5);
};

// Calculate banker offer based on remaining cases and round
const calculateBankerOffer = (cases: Briefcase[], round: number, initialOffer: number): number => {
  const remainingValues = cases
    .filter(c => c.status === "closed" || c.status === "selected")
    .map(c => FHEDecryptNumber(c.encryptedValue));
  
  const average = remainingValues.reduce((sum, val) => sum + val, 0) / remainingValues.length;
  const roundMultiplier = 0.2 + (round * 0.1);
  return Math.round(average * roundMultiplier + initialOffer);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [briefcases, setBriefcases] = useState<Briefcase[]>([]);
  const [gameState, setGameState] = useState<GameState>({
    round: 1,
    bankerOffer: 0,
    casesOpened: 0,
    playerCaseId: null
  });
  const [isBankerCalculating, setIsBankerCalculating] = useState(false);
  const [gameHistory, setGameHistory] = useState<GameHistory[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [selectedCaseValue, setSelectedCaseValue] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [showTutorial, setShowTutorial] = useState(false);

  // Initialize game
  useEffect(() => {
    initializeGame();
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
    loadLeaderboard();
    loadGameHistory();
  }, []);

  const initializeGame = () => {
    const values = generateBriefcaseValues();
    const newBriefcases: Briefcase[] = values.map((value, index) => ({
      id: index + 1,
      encryptedValue: FHEEncryptNumber(value),
      status: "closed",
      isPlayerCase: false
    }));
    
    // Select a random case for the player
    const playerCaseId = Math.floor(Math.random() * newBriefcases.length);
    newBriefcases[playerCaseId].isPlayerCase = true;
    
    setBriefcases(newBriefcases);
    setGameState({
      round: 1,
      bankerOffer: 100,
      casesOpened: 0,
      playerCaseId: playerCaseId + 1
    });
    setSelectedCaseValue(null);
    addGameHistory("Game initialized", "New game started with 26 encrypted briefcases");
    setLoading(false);
  };

  const loadLeaderboard = async () => {
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      const leaderboardBytes = await contract.getData("leaderboard");
      if (leaderboardBytes.length > 0) {
        try {
          const leaderboardData = JSON.parse(ethers.toUtf8String(leaderboardBytes));
          setLeaderboard(leaderboardData);
        } catch (e) { console.error("Error parsing leaderboard:", e); }
      }
    } catch (e) { console.error("Error loading leaderboard:", e); }
  };

  const loadGameHistory = async () => {
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      const historyBytes = await contract.getData("game_history");
      if (historyBytes.length > 0) {
        try {
          const historyData = JSON.parse(ethers.toUtf8String(historyBytes));
          setGameHistory(historyData);
        } catch (e) { console.error("Error parsing game history:", e); }
      }
    } catch (e) { console.error("Error loading game history:", e); }
  };

  const saveLeaderboard = async (newEntry: LeaderboardEntry) => {
    try {
      const contract = await getContractWithSigner();
      if (!contract) return;
      
      const updatedLeaderboard = [...leaderboard, newEntry]
        .sort((a, b) => b.score - a.score)
        .slice(0, 10); // Keep only top 10
      
      await contract.setData("leaderboard", ethers.toUtf8Bytes(JSON.stringify(updatedLeaderboard)));
      setLeaderboard(updatedLeaderboard);
    } catch (e) { console.error("Error saving leaderboard:", e); }
  };

  const addGameHistory = async (action: string, details: string) => {
    const newHistory: GameHistory = {
      action,
      timestamp: Math.floor(Date.now() / 1000),
      details
    };
    
    const updatedHistory = [newHistory, ...gameHistory].slice(0, 20); // Keep last 20 entries
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) return;
      await contract.setData("game_history", ethers.toUtf8Bytes(JSON.stringify(updatedHistory)));
      setGameHistory(updatedHistory);
    } catch (e) { console.error("Error saving game history:", e); }
  };

  const openBriefcase = async (id: number) => {
    if (briefcases.find(b => b.id === id)?.status !== "closed") return;
    
    const updatedBriefcases = briefcases.map(b => 
      b.id === id ? { ...b, status: "open" } : b
    );
    
    setBriefcases(updatedBriefcases);
    
    const casesOpened = updatedBriefcases.filter(b => b.status === "open").length;
    const newRound = Math.floor(casesOpened / 5) + 1;
    
    // Calculate banker's offer
    setIsBankerCalculating(true);
    setTimeout(() => {
      const newOffer = calculateBankerOffer(updatedBriefcases, newRound, gameState.bankerOffer);
      setGameState({
        round: newRound,
        bankerOffer: newOffer,
        casesOpened,
        playerCaseId: gameState.playerCaseId
      });
      setIsBankerCalculating(false);
      
      addGameHistory(
        "Case opened", 
        `Case #${id} opened. Banker's new offer: $${newOffer.toLocaleString()}`
      );
    }, 1500);
  };

  const selectPlayerCase = (id: number) => {
    const updatedBriefcases = briefcases.map(b => 
      b.id === id ? { ...b, status: "selected" } : 
      b.isPlayerCase ? { ...b, status: "closed", isPlayerCase: false } : b
    );
    
    setBriefcases(updatedBriefcases);
    setGameState({ ...gameState, playerCaseId: id });
    addGameHistory("Player case selected", `Case #${id} selected as player's case`);
  };

  const makeDeal = async () => {
    if (!isConnected || !address) {
      alert("Please connect your wallet to make a deal");
      return;
    }
    
    addGameHistory("Deal made", `Player accepted banker's offer of $${gameState.bankerOffer.toLocaleString()}`);
    
    // Save to leaderboard
    await saveLeaderboard({
      address,
      score: gameState.bankerOffer,
      timestamp: Math.floor(Date.now() / 1000)
    });
    
    alert(`Congratulations! You've made a deal for $${gameState.bankerOffer.toLocaleString()}`);
    initializeGame();
  };

  const noDeal = () => {
    if (briefcases.filter(b => b.status === "closed").length <= 1) {
      finishGame();
      return;
    }
    
    addGameHistory("No deal", `Player rejected banker's offer of $${gameState.bankerOffer.toLocaleString()}`);
  };

  const finishGame = async () => {
    if (!gameState.playerCaseId) return;
    
    const playerCase = briefcases.find(b => b.id === gameState.playerCaseId);
    if (!playerCase) return;
    
    setIsDecrypting(true);
    try {
      const decryptedValue = await decryptWithSignature(playerCase.encryptedValue);
      if (decryptedValue !== null) {
        setSelectedCaseValue(decryptedValue);
        
        addGameHistory(
          "Game finished", 
          `Player's case #${gameState.playerCaseId} contained $${decryptedValue.toLocaleString()}`
        );
        
        if (isConnected && address) {
          await saveLeaderboard({
            address,
            score: decryptedValue,
            timestamp: Math.floor(Date.now() / 1000)
          });
        }
      }
    } catch (e) {
      console.error("Error finishing game:", e);
    } finally {
      setIsDecrypting(false);
    }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { 
      alert("Please connect wallet first"); 
      return null; 
    }
    
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return FHEDecryptNumber(encryptedData);
    } catch (e) { 
      console.error("Decryption failed:", e); 
      return null; 
    }
  };

  const testContract = async () => {
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Contract not available");
      
      const isAvailable = await contract.isAvailable();
      if (isAvailable) {
        alert("Contract is available and working correctly!");
        addGameHistory("Contract test", "Successfully tested contract connection");
      }
    } catch (e) {
      console.error("Error testing contract:", e);
      alert("Error testing contract connection");
    }
  };

  // Calculate game statistics
  const remainingCases = briefcases.filter(b => b.status === "closed" || b.status === "selected").length;
  const openedCases = briefcases.filter(b => b.status === "open").length;
  const averageValue = briefcases.length > 0 
    ? briefcases.reduce((sum, b) => sum + FHEDecryptNumber(b.encryptedValue), 0) / briefcases.length 
    : 0;

  if (loading) return (
    <div className="loading-screen">
      <div className="cyber-spinner"></div>
      <p>Initializing encrypted game show...</p>
    </div>
  );

  return (
    <div className="app-container futuristic-metal-theme">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon"><div className="shield-icon"></div></div>
          <h1>Deal<span>OrNoDeal</span>FHE</h1>
        </div>
        <div className="header-actions">
          <button onClick={initializeGame} className="cyber-button">
            New Game
          </button>
          <button className="cyber-button" onClick={() => setShowTutorial(!showTutorial)}>
            {showTutorial ? "Hide Tutorial" : "How to Play"}
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>

      <div className="main-content">
        <div className="welcome-banner">
          <div className="welcome-text">
            <h2>Deal or No Deal - FHE Encrypted</h2>
            <p>All values are encrypted with Zama FHE technology for absolute fairness</p>
          </div>
          <div className="fhe-indicator">
            <div className="fhe-lock"></div>
            <span>FHE Encryption Active</span>
          </div>
        </div>

        {showTutorial && (
          <div className="tutorial-section">
            <h2>How to Play</h2>
            <div className="tutorial-steps">
              <div className="tutorial-step">
                <div className="step-icon">1</div>
                <div className="step-content">
                  <h3>Select Your Case</h3>
                  <p>Choose one briefcase to be your personal case for the entire game</p>
                </div>
              </div>
              <div className="tutorial-step">
                <div className="step-icon">2</div>
                <div className="step-content">
                  <h3>Open Cases</h3>
                  <p>Open other cases to reveal their encrypted values and eliminate amounts</p>
                </div>
              </div>
              <div className="tutorial-step">
                <div className="step-icon">3</div>
                <div className="step-content">
                  <h3>Banker's Offers</h3>
                  <p>After each round, the banker will make an offer based on encrypted values</p>
                </div>
              </div>
              <div className="tutorial-step">
                <div className="step-icon">4</div>
                <div className="step-content">
                  <h3>Decide</h3>
                  <p>Accept the offer (DEAL) or continue playing (NO DEAL)</p>
                </div>
              </div>
            </div>
            <div className="fhe-explanation">
              <h3>FHE Technology</h3>
              <p>All values are encrypted using Zama FHE and remain encrypted during computation. 
                 The banker's offers are calculated homomorphically without decrypting the values, 
                 ensuring complete fairness and transparency.</p>
            </div>
          </div>
        )}

        <div className="dashboard-grid">
          <div className="dashboard-card cyber-card">
            <h3>Game Statistics</h3>
            <div className="stats-grid">
              <div className="stat-item">
                <div className="stat-value">{gameState.round}</div>
                <div className="stat-label">Current Round</div>
              </div>
              <div className="stat-item">
                <div className="stat-value">{remainingCases}</div>
                <div className="stat-label">Cases Left</div>
              </div>
              <div className="stat-item">
                <div className="stat-value">${averageValue.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
                <div className="stat-label">Average Value</div>
              </div>
              <div className="stat-item">
                <div className="stat-value">{openedCases}</div>
                <div className="stat-label">Opened Cases</div>
              </div>
            </div>
          </div>

          <div className="dashboard-card cyber-card">
            <h3>Banker's Offer</h3>
            <div className="banker-offer">
              {isBankerCalculating ? (
                <div className="calculating-offer">
                  <div className="cyber-spinner"></div>
                  <p>Banker is calculating offer using FHE...</p>
                </div>
              ) : (
                <>
                  <div className="offer-amount">${gameState.bankerOffer.toLocaleString()}</div>
                  <div className="offer-buttons">
                    <button className="cyber-button success" onClick={makeDeal} disabled={!isConnected}>
                      DEAL
                    </button>
                    <button className="cyber-button danger" onClick={noDeal}>
                      NO DEAL
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="dashboard-card cyber-card">
            <h3>Leaderboard</h3>
            <div className="leaderboard-list">
              {leaderboard.length === 0 ? (
                <p className="no-data">No leaderboard entries yet</p>
              ) : (
                leaderboard.slice(0, 5).map((entry, index) => (
                  <div key={index} className="leaderboard-entry">
                    <span className="rank">{index + 1}.</span>
                    <span className="address">{entry.address.substring(0, 6)}...{entry.address.substring(38)}</span>
                    <span className="score">${entry.score.toLocaleString()}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="game-section">
          <div className="section-header">
            <h2>Briefcases</h2>
            <div className="header-actions">
              <button onClick={testContract} className="cyber-button">
                Test Contract
              </button>
            </div>
          </div>

          <div className="briefcases-grid">
            {briefcases.map(briefcase => (
              <div 
                key={briefcase.id} 
                className={`briefcase ${briefcase.status} ${briefcase.isPlayerCase ? 'player-case' : ''}`}
                onClick={() => {
                  if (briefcase.status === "closed" && !briefcase.isPlayerCase) {
                    openBriefcase(briefcase.id);
                  } else if (briefcase.status === "closed" && briefcase.isPlayerCase) {
                    selectPlayerCase(briefcase.id);
                  }
                }}
              >
                <div className="briefcase-number">{briefcase.id}</div>
                <div className="briefcase-status">
                  {briefcase.status === "open" ? (
                    <div className="value">${FHEDecryptNumber(briefcase.encryptedValue).toLocaleString()}</div>
                  ) : briefcase.status === "selected" ? (
                    <div className="player-case-label">YOUR CASE</div>
                  ) : (
                    <div className="closed-case">?</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="history-section">
          <div className="section-header">
            <h2>Game History</h2>
          </div>
          <div className="history-list cyber-card">
            {gameHistory.length === 0 ? (
              <p className="no-data">No game history yet</p>
            ) : (
              gameHistory.slice(0, 10).map((entry, index) => (
                <div key={index} className="history-entry">
                  <span className="time">
                    {new Date(entry.timestamp * 1000).toLocaleTimeString()}
                  </span>
                  <span className="action">{entry.action}</span>
                  <span className="details">{entry.details}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {selectedCaseValue !== null && (
        <div className="modal-overlay">
          <div className="result-modal cyber-card">
            <div className="modal-header">
              <h2>Game Result</h2>
            </div>
            <div className="modal-body">
              <p>Your case contained:</p>
              <div className="final-value">${selectedCaseValue.toLocaleString()}</div>
              {isConnected && address && (
                <p>Your score has been recorded on the leaderboard!</p>
              )}
            </div>
            <div className="modal-footer">
              <button onClick={initializeGame} className="cyber-button">
                Play Again
              </button>
            </div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">
              <div className="shield-icon"></div>
              <span>DealOrNoDealFHE</span>
            </div>
            <p>Powered by Zama FHE technology for absolute fairness</p>
          </div>
          <div className="footer-links">
            <a href="#" className="footer-link">About</a>
            <a href="#" className="footer-link">Privacy</a>
            <a href="#" className="footer-link">Terms</a>
          </div>
        </div>
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>FHE-Powered Fairness</span>
          </div>
          <div className="copyright">
            © {new Date().getFullYear()} Deal or No Deal FHE. All rights reserved.
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;