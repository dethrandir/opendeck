function on_play(ctx, self)
  -- Spy units are owned by the opposing board side once placed, so draw for the player who played it
  ctx:draw(ctx:actor(), 1)
end
