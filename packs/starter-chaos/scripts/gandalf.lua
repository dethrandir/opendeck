function on_play(ctx, self)
  local enemySide = ctx:opponent(self.owner)
  local highest = ctx:highest_units({ side = enemySide, row = "melee" })
  if #highest == 0 then return end
  local target = highest[1]
  ctx:damage(target, 3)
  ctx:add_status(target, "locked", 1)
  ctx:emit_vfx("lightning", { targetId = target.instanceId })
end
