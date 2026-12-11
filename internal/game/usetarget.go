package game

// useTarget: something is in p's use range, so its +use does something: E gets
// out of a car or a boat (or sits down from the deck), takes the floor weapon in
// sight, defuses The Big Diff, draws or plants it in a site, gets into a free car
// or boat, grabs or restocks a GPU (GPU Drop). The same checks the use actions
// make (runCmd, roundUse, gpuUse), asked without doing them. A USE that may fire
// the hook (BtnUseHook: the touch USE) fires it only when this is false
// (UseHook); the self-snapshot carries it (me.ut) for the client's prediction.
// Callers hold s.mu.
func (s *Server) useTarget(p *Player) bool {
	if p.body == nil || p.Dead {
		return false
	}
	if p.car != 0 || p.ride != 0 {
		return true
	}
	if p.inv != nil && s.aimedItem(p) >= 0 {
		return true
	}
	if s.canDefuse(p) {
		return true
	}
	if p.inv != nil && p.inv.Slots[BombSlot] != nil && s.inSite(p.Pos) && !s.gpuMode() && !s.ticketMode() && !s.raceMode() {
		return true
	}
	if s.carToBoard(p) != nil || s.boatToBoard(p) != nil {
		return true
	}
	return s.gpuMode() && s.gpuInReach(p) >= 0
}
