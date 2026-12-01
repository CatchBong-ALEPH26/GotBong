export const unsupportedAccusationLines = {
  kim: '아니, 뭐가 수상한지 말을 하세요. 아까부터 저라고만 하시잖아요.',
  hwangyc: '아니, 내가 범인이라는 근거가 뭔데? 아까부터 나라고만 하잖아.',
  won: '아까부터 왜 자꾸 나라고 몰아가? 짜증나게 하지마.',
  hwanggh: '잠깐만요. 계속 저라고 하시면 저도 기분 나빠요. 진짜 나라고 생각하면 이유를 말해.'
};

export function hasAccusationReaction(turn, tally) {
  return !!turn.id && tally?.unsupportedAccusations?.[turn.npc]?.shownOn === turn.id;
}
