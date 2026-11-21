function on_play(ctx, self)
  ctx:add_status(self, "immune", 1)
  ctx:add_status(self, "shield", 1)
  local enemy = ctx:random_unit({ side = ctx:opponent(self.owner) })
  if enemy then
    ctx:damage(enemy, 2)
    ctx:emit_vfx("lightning", { targetId = enemy.instanceId })
  end
end
