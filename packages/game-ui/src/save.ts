/**
 * The one unfinished match that a game keeps in this browser. `version` goes up with any change to what is
 * kept, and `isPlayable` says whether today's game can go on from it; a match that fails either is dropped.
 * The browser may refuse storage, or have no room left. The match is then not kept, and play goes on.
 */
export const createSave = <Match>(key: string, version: number, isPlayable: (match: Match) => boolean) => {
  const clear = () => { try { localStorage.removeItem(key); } catch { /* See above. */ } };
  return {
    read(): Match | undefined {
      try {
        const text = localStorage.getItem(key);
        if (text === null) return undefined;
        const kept = JSON.parse(text) as { version: number; match: Match };
        if (kept.version === version && isPlayable(kept.match)) return kept.match;
      } catch { /* What is there is no match of this game. */ }
      clear();
      return undefined;
    },
    write(match: Match) {
      try { localStorage.setItem(key, JSON.stringify({ version, match })); } catch { /* See above. */ }
    },
    clear,
  };
};
