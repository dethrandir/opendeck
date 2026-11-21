function on_turn_end(ctx, self)
  local enemy = ctx:random_unit({ side = ctx:opponent(self.owner) })
  if enemy then
    ctx:damage(enemy, 1)
    ctx:emit_vfx("hit_slash", { targetId = enemy.instanceId })
  end
end
