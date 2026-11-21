function on_play(ctx, self, target)
  if not target then return end
  ctx:add_status(target, "vitality", 3)
  ctx:emit_vfx("heal_pulse", { targetId = target.instanceId })
end
